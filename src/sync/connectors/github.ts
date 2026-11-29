import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Connector, SourceChangesInput } from "../model.js";

/** The parts of a GitHub REST issue the connector reads. */
export interface GitHubIssue {
  number: number;
  html_url: string;
  title: string;
  body: string | null;
  state: "open" | "closed";
  state_reason: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  user: { login: string } | null;
  assignees: { login: string }[];
  labels: { name: string; color: string; description: string | null }[];
  milestone: { title: string; description: string | null; due_on: string | null; state: "open" | "closed" } | null;
  parent_issue_url?: string | null;
  /** Present only when the "issue" is really a pull request. */
  pull_request?: unknown;
}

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
const NOT_PLANNED = { name: "not planned", color: "#ededed", description: "Closed on GitHub as not planned" };
/**
 * How far before the start of a run the next one reads from. This machine's clock
 * and GitHub's need not agree; reading a change twice is harmless, missing one is not.
 */
const OVERLAP_MS = 10 * 60 * 1000;

const numberOf = (url: string): string => url.slice(url.lastIndexOf("/") + 1);
const inRepo = (repo: string, apiUrl: string): boolean => apiUrl.toLowerCase().includes(`/repos/${repo.toLowerCase()}/issues/`);
/** A comment's id, from the only place the web and the API both show it. */
export const commentIdOf = (htmlUrl: string): string => /#issuecomment-(\d+)$/.exec(htmlUrl)?.[1] ?? htmlUrl;
const login = (u: { login: string } | null): string => u?.login ?? "ghost";
const color = (c: string): string | undefined => (/^[0-9a-fA-F]{6}$/.test(c) ? `#${c}` : undefined);

/** GitHub's issues and comments in the form the sync writes. Pull requests, and comments on them, are left out. */
export function toChanges(repo: string, issues: GitHubIssue[], comments: GitHubComment[]): { changes: SourceChangesInput; notes: Record<string, number> } {
  const pulls = new Set(issues.filter((i) => i.pull_request).map((i) => String(i.number)));
  return {
    changes: {
      issues: issues.filter((i) => !i.pull_request).map((i) => {
        const labels = i.labels.map((l) => {
          const c = color(l.color);
          return { name: l.name, ...(c ? { color: c } : {}), ...(l.description ? { description: l.description } : {}) };
        });
        return {
          externalId: String(i.number),
          // The way GitHub itself names an issue from outside its repository.
          key: `${repo}#${i.number}`,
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
          ...(i.milestone ? {
            milestone: {
              name: i.milestone.title, closed: i.milestone.state === "closed",
              ...(i.milestone.description ? { description: i.milestone.description } : {}),
              ...(i.milestone.due_on ? { dueDate: i.milestone.due_on.slice(0, 10) } : {}),
            },
          } : {}),
          // A parent in another repository is not in this mirror; its number would name the wrong issue here.
          ...(i.parent_issue_url && inRepo(repo, i.parent_issue_url) ? { parentExternalId: numberOf(i.parent_issue_url) } : {}),
        };
      }),
      comments: comments.filter((c) => !pulls.has(numberOf(c.issue_url))).map((c) => ({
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
      const [issues, comments] = await Promise.all([
        read<GitHubIssue>(`repos/${repo}/issues?state=all&per_page=100&direction=asc${since}`),
        read<GitHubComment>(`repos/${repo}/issues/comments?per_page=100${since}`),
      ]);
      return { ...toChanges(repo, issues, comments), cursor: cursorNext };
    },
  };
}
