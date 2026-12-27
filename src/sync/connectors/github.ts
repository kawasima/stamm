import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Connector, SourceChangesInput } from "../model.js";

/** The parts of a GitHub REST issue the connector reads. */
export interface GitHubIssue {
  number: number;
  html_url: string;
  /** The issue's repository under the name it has now, whatever name it was asked for by. */
  repository_url: string;
  title: string;
  body: string | null;
  state: "open" | "closed";
  state_reason: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  user: { login: string } | null;
  assignees: { login: string }[];
  labels: GitHubLabel[];
  milestone: GitHubMilestone | null;
  parent_issue_url?: string | null;
  /** Present only when the "issue" is really a pull request. */
  pull_request?: unknown;
}

export interface GitHubLabel { id: number; name: string; color: string; description: string | null }
export interface GitHubMilestone { number: number; title: string; description: string | null; due_on: string | null; state: "open" | "closed" }

export interface GitHubComment {
  html_url: string;
  issue_url: string;
  body: string | null;
  created_at: string;
  updated_at: string;
  user: { login: string } | null;
}

/** Reads every page of a GitHub REST listing. */
export type ReadGitHub = <T>(path: string) => Promise<T[]>;

const REPO = /^[\w.-]+\/[\w.-]+$/;
/**
 * GitHub closes an issue as not planned without a label; the copy carries one. Its
 * id is no number, so it is no label of the repository, whatever they are named.
 */
const NOT_PLANNED = { externalId: "state:not_planned", name: "not planned", color: "#ededed", description: "Closed on GitHub as not planned" };
/**
 * How far before the start of a run the next one reads from. This machine's clock
 * and GitHub's need not agree; reading a change twice is harmless, missing one is not.
 */
const OVERLAP_MS = 10 * 60 * 1000;

const numberOf = (url: string): string => url.slice(url.lastIndexOf("/") + 1);
/** The repository an API URL of an issue is in, as its `repository_url` says it. */
const repositoryOf = (issueApiUrl: string): string => issueApiUrl.slice(0, issueApiUrl.lastIndexOf("/issues/"));
const API_REPOS = "https://api.github.com/repos/";
/** A comment's id, from the only place the web and the API both show it. */
export const commentIdOf = (htmlUrl: string): string => /#issuecomment-(\d+)$/.exec(htmlUrl)?.[1] ?? htmlUrl;
const lower = (s: string): string => s.toLowerCase();
const login = (u: { login: string } | null): string => u?.login ?? "ghost";
const color = (c: string): string | undefined => (/^[0-9a-fA-F]{6}$/.test(c) ? `#${c.toLowerCase()}` : undefined);

const label = (l: GitHubLabel) => {
  const c = color(l.color);
  return { externalId: String(l.id), name: l.name, ...(c ? { color: c } : {}), ...(l.description ? { description: l.description } : {}) };
};
const milestone = (m: GitHubMilestone) => ({
  externalId: String(m.number), name: m.title, closed: m.state === "closed",
  ...(m.description ? { description: m.description } : {}),
  ...(m.due_on ? { dueDate: m.due_on.slice(0, 10) } : {}),
});

/**
 * GitHub's issues and comments in the form the sync writes, with every label and
 * milestone of the repository when they are given. Pull requests, and comments on
 * them, are left out.
 */
export function toChanges(
  issues: GitHubIssue[], comments: GitHubComment[], all?: { labels: GitHubLabel[]; milestones: GitHubMilestone[] },
): { changes: SourceChangesInput; notes: Record<string, number> } {
  const pulls = new Set(issues.filter((i) => i.pull_request).map((i) => String(i.number)));
  return {
    changes: {
      ...(all ? { labels: [...all.labels.map(label), NOT_PLANNED], milestones: all.milestones.map(milestone) } : {}),
      issues: issues.filter((i) => !i.pull_request).map((i) => {
        const labels = i.labels.map(label);
        return {
          externalId: String(i.number),
          // The way GitHub itself names an issue from outside its repository.
          key: `${i.repository_url.slice(API_REPOS.length)}#${i.number}`,
          url: i.html_url,
          title: i.title,
          ...(i.body ? { body: i.body } : {}),
          author: login(i.user),
          assignees: i.assignees.map((a) => a.login),
          createdAt: i.created_at,
          updatedAt: i.updated_at,
          status: { closed: i.state === "closed" },
          ...(i.closed_at ? { closedAt: i.closed_at } : {}),
          labels: i.state_reason === "not_planned" ? [...labels, NOT_PLANNED] : labels,
          ...(i.milestone ? { milestone: milestone(i.milestone) } : {}),
          // A parent in another repository is not in this mirror; its number would name the wrong issue here.
          ...(i.parent_issue_url && lower(repositoryOf(i.parent_issue_url)) === lower(i.repository_url) ? { parentExternalId: numberOf(i.parent_issue_url) } : {}),
        };
      }),
      // A comment on a pull request says so in its URL, whether or not the pull request was read this time.
      comments: comments.filter((c) => !pulls.has(numberOf(c.issue_url)) && !c.html_url.includes("/pull/")).map((c) => ({
        externalId: commentIdOf(c.html_url),
        url: c.html_url,
        issueExternalId: numberOf(c.issue_url),
        ...(c.body ? { body: c.body } : {}),
        author: login(c.user),
        createdAt: c.created_at,
        updatedAt: c.updated_at,
      })),
    },
    notes: { pullRequestsSkipped: pulls.size },
  };
}

/** Reads GitHub through the `gh` CLI, which must be logged in. */
const viaGh: ReadGitHub = async <T>(path: string): Promise<T[]> => {
  const { stdout } = await promisify(execFile)("gh", ["api", "--paginate", path, "--jq", ".[]"], { maxBuffer: 1024 * 1024 * 1024 });
  return stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as T);
};

/** GitHub issues (not pull requests) and their comments. A source is "owner/name". */
export function githubConnector(read: ReadGitHub = viaGh, now: () => Date = () => new Date()): Connector {
  const checked = (source: string): string => {
    if (!REPO.test(source)) throw new Error(`A GitHub source is owner/name, got "${source}"`);
    return source;
  };
  return {
    system: "github",
    label: "GitHub",
    describe: (source) => ({ sourceUrl: `https://github.com/${checked(source)}`, name: source }),
    fetch: async (source, cursor) => {
      const repo = checked(source);
      const cursorNext = new Date(now().getTime() - OVERLAP_MS).toISOString();
      const since = cursor ? `&since=${encodeURIComponent(cursor)}` : "";
      // Labels and milestones are few and have no "since": they are read whole every time.
      const [issues, comments, labels, milestones] = await Promise.all([
        read<GitHubIssue>(`repos/${repo}/issues?state=all&per_page=100&direction=asc${since}`),
        read<GitHubComment>(`repos/${repo}/issues/comments?per_page=100${since}`),
        read<GitHubLabel>(`repos/${repo}/labels?per_page=100`),
        read<GitHubMilestone>(`repos/${repo}/milestones?state=all&per_page=100`),
      ]);
      return { ...toChanges(issues, comments, { labels, milestones }), cursor: cursorNext };
    },
  };
}
