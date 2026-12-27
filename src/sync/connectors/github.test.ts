import { describe, expect, it } from "vitest";
import { SourceChanges } from "../model.js";
import { githubConnector, toChanges, type GitHubComment, type GitHubIssue, type GitHubLabel, type GitHubMilestone } from "./github.js";

const REPO = "acme/app";
const url = (n: number) => `https://github.com/${REPO}/issues/${n}`;
const issue = (n: number, over: Partial<GitHubIssue> = {}): GitHubIssue => ({
  number: n, html_url: url(n), repository_url: `https://api.github.com/repos/${REPO}`, title: `Issue ${n}`, body: `Body ${n}`, state: "open", state_reason: null,
  created_at: `2026-01-0${n}T00:00:00Z`, updated_at: `2026-01-0${n}T00:00:00Z`, closed_at: null,
  user: { login: "octo" }, assignees: [], labels: [], milestone: null, ...over,
});
const comment = (n: number, id: number, over: Partial<GitHubComment> = {}): GitHubComment => ({
  html_url: `${url(n)}#issuecomment-${id}`, issue_url: `https://api.github.com/repos/${REPO}/issues/${n}`,
  body: `Comment ${id}`, created_at: "2026-01-02T00:00:00Z", updated_at: "2026-01-03T00:00:00Z", user: { login: "octo" }, ...over,
});

describe("GitHub issues in the form the sync writes", () => {
  it("carry what GitHub says of them", () => {
    const { changes } = toChanges([issue(1, {
      state: "closed", state_reason: "completed", closed_at: "2026-01-05T00:00:00Z", assignees: [{ login: "Me" }],
      labels: [{ id: 5, name: "bug", color: "d73a4a", description: "Broken" }, { id: 6, name: "odd", color: "nope", description: null }],
      milestone: { number: 3, title: "v1", description: null, due_on: "2026-02-01T08:00:00Z", state: "closed" },
      parent_issue_url: `https://api.github.com/repos/${REPO}/issues/7`,
    })], []);
    expect(changes.issues).toEqual([{
      externalId: "1", key: "acme/app#1", url: url(1), title: "Issue 1", body: "Body 1", author: "octo", assignees: ["Me"],
      createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", status: { closed: true }, closedAt: "2026-01-05T00:00:00Z",
      labels: [{ externalId: "5", name: "bug", color: "#d73a4a", description: "Broken" }, { externalId: "6", name: "odd" }],
      milestone: { externalId: "3", name: "v1", closed: true, dueDate: "2026-02-01" }, parentExternalId: "7",
    }]);
  });

  it("say so with a label when closed as not planned, name a deleted author ghost, and leave an empty body out", () => {
    const { changes } = toChanges([issue(1, { state: "closed", state_reason: "not_planned", closed_at: "2026-01-06T00:00:00Z", user: null, body: null })], [comment(1, 11, { user: null, body: null })]);
    expect(changes.issues[0]).toMatchObject({ author: "ghost", labels: [{ externalId: "state:not_planned", name: "not planned", color: "#ededed" }] });
    expect(changes.issues[0]).not.toHaveProperty("body");
    expect(changes.comments).toEqual([{ externalId: "11", url: `${url(1)}#issuecomment-11`, issueExternalId: "1", author: "ghost", createdAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-03T00:00:00Z" }]);
  });

  it("name a parent only when it is in the same repository", () => {
    const parent = (repo: string) => toChanges([issue(2, { parent_issue_url: `https://api.github.com/repos/${repo}/issues/1` })], []).changes.issues[0]!;
    expect(parent("Acme/App").parentExternalId).toBe("1");
    expect(parent("acme/other")).not.toHaveProperty("parentExternalId");
    expect(parent("acme/app-two")).not.toHaveProperty("parentExternalId");
  });

  it("go by the name the repository has now, whatever name it was asked for by", () => {
    // Renamed from acme/app: GitHub answers for the old name, and says the new one.
    const NOW = "https://api.github.com/repos/acme/renamed";
    const [renamed] = toChanges([issue(2, { repository_url: NOW, parent_issue_url: `${NOW}/issues/1` })], []).changes.issues;
    expect(renamed).toMatchObject({ key: "acme/renamed#2", parentExternalId: "1" });
  });

  it("leave out pull requests and the comments on them, and count them", () => {
    const { changes, notes } = toChanges([issue(1), issue(2, { pull_request: {} })], [comment(1, 11), comment(2, 12)]);
    expect(changes.issues.map((i) => i.externalId)).toEqual(["1"]);
    expect(changes.comments.map((c) => c.externalId)).toEqual(["11"]);
    expect(notes).toEqual({ pullRequestsSkipped: 1 });
  });

  it("leave out a comment on a pull request that was not read this time", () => {
    const onPull = comment(9, 99, { html_url: `https://github.com/${REPO}/pull/9#issuecomment-99` });
    expect(toChanges([issue(1)], [comment(1, 11), onPull]).changes.comments.map((c) => c.externalId)).toEqual(["11"]);
  });

  it("are what the sync accepts", () => {
    const bug = { id: 5, name: "bug", color: "d73a4a", description: null };
    const { changes } = toChanges([issue(1), issue(2, { state: "closed", closed_at: "2026-01-05T00:00:00Z", labels: [bug] })], [comment(1, 11)], { labels: [bug], milestones: [] });
    expect(() => SourceChanges.parse(changes)).not.toThrow();
  });

  it("tell every label and milestone of the repository, a label for not planned among them", () => {
    const { changes } = toChanges([], [], {
      labels: [{ id: 5, name: "not planned", color: "000000", description: null }],
      milestones: [{ number: 2, title: "v2", description: "Next", due_on: null, state: "open" }],
    });
    // A label of the repository named "not planned" is a label of its own, not the one GitHub's state stands for.
    expect(changes.labels).toEqual([
      { externalId: "5", name: "not planned", color: "#000000" },
      { externalId: "state:not_planned", name: "not planned", color: "#ededed", description: "Closed on GitHub as not planned" },
    ]);
    expect(changes.milestones).toEqual([{ externalId: "2", name: "v2", description: "Next", closed: false }]);
  });
});

describe("the GitHub connector", () => {
  const reading = (issues: GitHubIssue[] = [], comments: GitHubComment[] = [], labels: GitHubLabel[] = [], milestones: GitHubMilestone[] = []) => {
    const paths: string[] = [];
    const read = async <T>(path: string): Promise<T[]> => {
      paths.push(path);
      return (path.includes("/issues/comments") ? comments : path.includes("/labels") ? labels : path.includes("/milestones") ? milestones : issues) as T[];
    };
    return { paths, connector: githubConnector(read, () => new Date("2026-03-01T12:00:00.000Z")) };
  };

  it("reads everything the first time, and what was updated since the cursor afterwards", async () => {
    const { paths, connector } = reading([issue(1)], [comment(1, 11)]);
    const first = await connector.fetch(REPO);
    const whole = [`repos/${REPO}/labels?per_page=100`, `repos/${REPO}/milestones?state=all&per_page=100`];
    expect(paths).toEqual([`repos/${REPO}/issues?state=all&per_page=100&direction=asc`, `repos/${REPO}/issues/comments?per_page=100`, ...whole]);
    expect(first.changes.issues).toHaveLength(1);
    await connector.fetch(REPO, first.cursor);
    // Labels and milestones have no "since": they are read whole each time.
    expect(paths.slice(4)).toEqual([
      `repos/${REPO}/issues?state=all&per_page=100&direction=asc&since=2026-03-01T11%3A50%3A00.000Z`,
      `repos/${REPO}/issues/comments?per_page=100&since=2026-03-01T11%3A50%3A00.000Z`,
      ...whole,
    ]);
  });

  it("hands back a cursor from before it started reading, so nothing that changes meanwhile is missed", async () => {
    // Reading takes an hour here; the cursor must not move with it.
    let time = Date.parse("2026-03-01T12:00:00.000Z");
    const read = async <T>(): Promise<T[]> => { time += 60 * 60 * 1000; return []; };
    expect((await githubConnector(read, () => new Date(time)).fetch(REPO)).cursor).toBe("2026-03-01T11:50:00.000Z");
  });

  it("says where a repository lives, and refuses what is not one", async () => {
    const { connector, paths } = reading();
    expect(connector.describe(REPO)).toEqual({ sourceUrl: "https://github.com/acme/app", name: "acme/app" });
    expect(() => connector.describe("acme/app/../../user")).toThrow(/owner\/name/);
    await expect(connector.fetch("acme app")).rejects.toThrow(/owner\/name/);
    expect(paths).toEqual([]);
  });
});
