import { describe, expect, it } from "vitest";
import { createSqlBehaviors } from "../impl/index.js";
import { createTestDb } from "../impl/test-db.js";
import { ensureBootstrapped } from "../impl/bootstrap.js";
import { MirrorReadOnlyError } from "../impl/errors.js";
import { runSync, type SyncOptions } from "./apply.js";
import type { Connector, SourceChangesInput } from "./model.js";

type Issue = SourceChangesInput["issues"][number];
type Comment = SourceChangesInput["comments"][number];

const BASE = "https://tracker.example/acme/app";
const day = (n: number) => `2026-01-${String(n).padStart(2, "0")}T00:00:00Z`;
const at = (n: number) => new Date(day(n)).toISOString();
const issue = (n: number, over: Partial<Issue> = {}): Issue => ({
  externalId: String(n), key: `#${n}`, url: `${BASE}/issues/${n}`, title: `Issue ${n}`, body: `Body ${n}`,
  author: "octo", createdAt: day(n), updatedAt: day(n), status: { closed: false }, ...over,
});
const comment = (n: number, id: number, created: string, over: Partial<Comment> = {}): Comment => ({
  externalId: String(id), url: `${BASE}/issues/${n}#note-${id}`, issueExternalId: String(n), body: `Comment ${id}`,
  author: "octo", createdAt: created, updatedAt: created, ...over,
});

async function world() {
  const db = await createTestDb();
  const NOW = "2026-06-01T00:00:00.000Z";
  let clock: string | undefined;
  /** The time it really is moves on a second with every run. */
  let elapsed = 0;
  const now = () => clock ?? new Date(Date.parse(NOW) + elapsed * 1000).toISOString();
  const b = createSqlBehaviors(db, { now });
  const seed = (await ensureBootstrapped(b))!;
  const A = seed.adminId;
  const deps = { behaviors: createSqlBehaviors(db, { now, silent: true, sync: true }), setClock: (t: string | undefined) => { clock = t; } };

  /** What the connector was asked for, and what it hands over next. */
  const asked: (string | undefined)[] = [];
  let next: SourceChangesInput & { fail?: string } = { issues: [], comments: [] };
  let runs = 0;
  const connector: Connector = {
    system: "fake", label: "Fake",
    describe: (source) => ({ sourceUrl: `https://tracker.example/${source}`, name: source }),
    fetch: async (_source, cursor) => {
      asked.push(cursor);
      if (next.fail) throw new Error(next.fail);
      return { changes: next, cursor: `cursor-${++runs}`, notes: { skippedOverThere: 1 } };
    },
  };
  const start = (opts: Partial<SyncOptions>) => runSync(deps, connector, { source: "acme/app", project: "app", ...opts }).finally(() => { elapsed++; });
  const run = (issues: Issue[], comments: Comment[] = [], opts: Partial<SyncOptions> = {}) => {
    next = { issues, comments };
    return start(opts);
  };
  /** A run handed exactly these changes, labels and milestones told whole among them. */
  const runChanges = (changes: SourceChangesInput, opts: Partial<SyncOptions> = {}) => {
    next = changes;
    return start(opts);
  };
  /** A run in which reading the other system fails. */
  const runUnreadable = (message: string, opts: Partial<SyncOptions> = {}) => {
    next = { issues: [], comments: [], fail: message };
    return start(opts);
  };
  const project = async () => (await b.getProjectByIdentifier({ actorId: A, identifier: "app" }))!;
  const list = async () =>
    (await b.listIssues({ actorId: A, filter: { projectId: (await project()).id }, include: ["labels", "parent", "milestone", "assignees", "schedule", "estimation"], sortBy: "number", pagination: { limit: 50 } })).items;
  const commentsOf = async (issueId: string) => (await b.listComments({ actorId: A, issueId, pagination: { limit: 50 } })).items;
  const history = async (issueId: string) => (await b.listIssueStatusHistory({ actorId: A, issueId, pagination: { limit: 50 } })).items;
  const statusNames = async () => new Map((await b.listStatuses({ actorId: A, pagination: { limit: 100 } })).items.map((s) => [s.id, s.name]));
  const syncRuns = async () => (await b.listSyncRuns({ actorId: A, projectId: (await project()).id, pagination: { limit: 50 } })).items;
  return { db, b, seed, A, asked, run, runChanges, runUnreadable, project, list, commentsOf, history, statusNames, syncRuns, NOW };
}

describe("the first run", () => {
  it("makes the project a mirror and copies issues with their times, state, labels, milestone and parent", async () => {
    const w = await world();
    const { report } = await w.run([
      issue(1, { status: { closed: true }, closedAt: day(5), labels: [{ externalId: "bug", name: "bug", color: "#d73a4a", description: "Broken" }], milestone: { externalId: "v1", name: "v1", dueDate: "2026-02-01", closed: true } }),
      issue(2, { parentExternalId: "1" }),
      issue(3, { labels: [{ externalId: "plain", name: "plain" }], startDate: "2026-01-10", dueDate: "2026-01-20" }),
    ], [comment(1, 11, day(2)), comment(1, 12, day(6))]);
    expect(report).toMatchObject({ issues: 3, created: 3, commentsCreated: 2, parentsSet: 1, labelsCreated: 2, milestonesCreated: 1, skippedOverThere: 1 });

    const p = await w.project();
    expect(p).toMatchObject({ name: "acme/app", mirror: { system: "fake", sourceUrl: BASE, lastSyncedAt: w.NOW } });
    const [first, second, third] = await w.list();
    expect(first).toMatchObject({ statusId: w.seed.statusIds.done, external: { system: "fake", key: "#1", url: `${BASE}/issues/1` } });
    expect(first!.labels!.map((l) => [l.name, l.color])).toEqual([["bug", "#d73a4a"]]);
    expect(first!.milestone).toMatchObject({ name: "v1", status: "closed" });
    expect(second!.statusId).toBe(w.seed.statusIds.todo);
    expect(second!.parent!.id).toBe(first!.id);
    expect(third!.labels!.map((l) => l.color)).toEqual(["#ededed"]);
    expect(third!.schedule).toMatchObject({ startDate: "2026-01-10", dueDate: "2026-01-20" });

    expect((await w.history(first!.id)).map((h) => h.occurredAt)).toEqual([at(1), at(5)]);
    expect((await w.commentsOf(first!.id)).map((c) => c.occurredAt)).toEqual([at(2), at(6)]);
    const created = await w.db.selectFrom("activity_entries").select("occurred_at").where("target_id", "=", first!.id).where("action", "=", "created").executeTakeFirst();
    expect(created!.occurred_at).toBe(at(1));
    expect(await w.syncRuns()).toMatchObject([{ outcome: "succeeded", cursor: "cursor-1", occurredAt: w.NOW, report: { created: 3 } }]);
    await w.db.destroy();
  });

  it("leaves a project nobody else can write to", async () => {
    const w = await world();
    await w.run([issue(1)]);
    const [first] = await w.list();
    await expect(w.b.createComment({ actorId: w.A, issueId: first!.id, body: "by hand" })).rejects.toBeInstanceOf(MirrorReadOnlyError);
    await expect(w.b.updateIssue({ actorId: w.A, issueId: first!.id, subject: "by hand" })).rejects.toBeInstanceOf(MirrorReadOnlyError);
    await w.db.destroy();
  });

  it("refuses a project that is not a mirror, another source's mirror, and a mapping to an unknown user", async () => {
    const w = await world();
    await expect(w.run([issue(1)], [], { project: "default" })).rejects.toThrow(/exists and is not a mirror/);
    await expect(w.run([issue(1)], [], { userMap: { octo: "nobody" } })).rejects.toThrow(/No stamm user with login "nobody"/);
    expect(await w.b.getProjectByIdentifier({ actorId: w.A, identifier: "app" })).toBeNull();
    await w.run([issue(1)]);
    await expect(w.run([issue(1)], [], { source: "acme/other" })).rejects.toThrow(/mirrors https:\/\/tracker.example\/acme\/app, not/);
    await w.db.destroy();
  });

  it("writes nothing on a dry run, and reports what a real run would do", async () => {
    const w = await world();
    const dry = await w.run([issue(1)], [comment(1, 11, day(2))], { dryRun: true });
    expect(dry.report).toMatchObject({ created: 1, commentsCreated: 1 });
    expect(await w.b.getProjectByIdentifier({ actorId: w.A, identifier: "app" })).toBeNull();
    expect((await w.b.listUsers({ actorId: w.A, pagination: { limit: 100 } })).items.map((u) => u.login)).not.toContain("fake-sync");

    await w.run([issue(1)], [comment(1, 11, day(2))]);
    const again = await w.run([issue(1, { title: "Renamed" })], [comment(1, 11, day(2), { body: "Edited" })], { dryRun: true });
    expect(again.report).toMatchObject({ created: 0, updated: 1, commentsUpdated: 1 });
    expect((await w.list())[0]!.subject).toBe("Issue 1");
    expect(await w.syncRuns()).toHaveLength(1);
    await w.db.destroy();
  });
});

describe("who wrote what", () => {
  it("names an unmapped author in the text and writes a mapped one as their user here", async () => {
    const w = await world();
    const result = await w.run(
      [issue(1, { assignees: ["Me", "octo"] }), issue(2, { author: "Me" })],
      [comment(1, 11, day(2), { author: "Me" }), comment(1, 12, day(3), { author: "ghost" })],
      { userMap: { me: "member" } },
    );
    const [first, second] = await w.list();
    expect(first!.description).toBe(`> [#1](${BASE}/issues/1) by octo\n\nBody 1`);
    expect(first!.assignees!.map((u) => u.id)).toEqual([w.seed.memberId]);
    expect(second!.authorId).toBe(w.seed.memberId);
    expect(second!.description).toBe("Body 2");
    const [byMe, byGhost] = await w.commentsOf(first!.id);
    expect(byMe).toMatchObject({ authorId: w.seed.memberId, body: `> [Fake comment](${BASE}/issues/1#note-11)\n\nComment 11` });
    expect(byGhost!.body).toBe(`> [Fake comment](${BASE}/issues/1#note-12) by ghost\n\nComment 12`);
    expect(result.unmappedAuthors).toEqual({ octo: 1, ghost: 1 });
    expect(result.unmappedAssignees).toEqual({ octo: 1 });
    await w.db.destroy();
  });

  it("keeps a mapping once given", async () => {
    const w = await world();
    await w.run([issue(1, { author: "Me" })], [], { userMap: { Me: "member" } });
    const { report } = await w.run([issue(1, { author: "Me" }), issue(2, { author: "me" })]);
    expect(report).toMatchObject({ created: 1, unchanged: 1 });
    expect((await w.list()).map((i) => i.authorId)).toEqual([w.seed.memberId, w.seed.memberId]);
    await w.db.destroy();
  });

  it("does not take a login over there for the user of the same name here", async () => {
    const w = await world();
    await w.run([issue(1, { author: "member" })]);
    expect((await w.list())[0]!.authorId).not.toBe(w.seed.memberId);
    await w.db.destroy();
  });

  it("notifies nobody, even when a text mentions a member", async () => {
    const w = await world();
    await w.run([issue(1)], [comment(1, 11, day(2), { body: "ping @member" })], { userMap: { someone: "member" } });
    expect((await w.b.listNotifications({ actorId: w.seed.memberId, pagination: { limit: 10 } })).items).toEqual([]);
    await w.db.destroy();
  });
});

describe("a later run", () => {
  it("reads from where the last good run ended, changes nothing when nothing changed, and takes the same change twice", async () => {
    const w = await world();
    const c = comment(1, 11, day(2));
    await w.run([issue(1), issue(2)], [c]);
    const before = JSON.stringify([await w.list(), await w.commentsOf((await w.list())[0]!.id), await w.history((await w.list())[0]!.id)]);
    expect((await w.run([issue(1), issue(2), issue(2)], [c, c])).report).toMatchObject({ issues: 2, existing: 2, created: 0, updated: 0, unchanged: 2, commentsCreated: 0, commentsUpdated: 0 });
    expect(JSON.stringify([await w.list(), await w.commentsOf((await w.list())[0]!.id), await w.history((await w.list())[0]!.id)]) === before).toBe(true);
    await w.run([], [], { full: true });
    expect(w.asked).toEqual([undefined, "cursor-1", undefined]);
    await w.db.destroy();
  });

  it("takes over what changed over there: text, labels, people, dates, comments, and open or closed", async () => {
    const w = await world();
    const c = comment(1, 11, day(2));
    await w.run([issue(1), issue(2)], [c], { userMap: { me: "member" } });
    const { report } = await w.run(
      [issue(1, { title: "Renamed", updatedAt: day(9), status: { closed: true }, closedAt: day(9), labels: [{ externalId: "bug", name: "bug" }], assignees: ["me"], dueDate: "2026-03-01" }), issue(2), issue(3)],
      [{ ...c, body: "Edited", updatedAt: day(8) }, comment(1, 12, day(8))],
    );
    expect(report).toMatchObject({ created: 1, updated: 1, unchanged: 1, commentsCreated: 1, commentsUpdated: 1 });
    const [first] = await w.list();
    expect(first).toMatchObject({ subject: "Renamed", statusId: w.seed.statusIds.done });
    expect(first!.labels!.map((l) => l.name)).toEqual(["bug"]);
    expect(first!.assignees!.map((u) => u.id)).toEqual([w.seed.memberId]);
    expect(first!.schedule!.dueDate).toBe("2026-03-01");
    expect((await w.commentsOf(first!.id)).map((x) => x.body.split("\n\n")[1])).toEqual(["Edited", "Comment 12"]);
    expect((await w.history(first!.id)).map((h) => h.occurredAt)).toEqual([at(1), at(9)]);

    await w.run([issue(1, { title: "Renamed", updatedAt: day(12), labels: [{ externalId: "bug", name: "bug" }], assignees: ["me"], dueDate: "2026-03-01" })]);
    expect((await w.list())[0]!.statusId).toBe(w.seed.statusIds.todo);
    expect((await w.history(first!.id)).map((h) => h.occurredAt)).toEqual([at(1), at(9), at(12)]);
    await w.db.destroy();
  });

  it("takes a comment whose issue did not change, and skips one whose issue it never saw", async () => {
    const w = await world();
    await w.run([issue(1)], [comment(1, 11, day(2))]);
    const { report } = await w.run([], [comment(1, 12, day(3)), comment(1, 11, day(2), { body: "Edited", updatedAt: day(4) }), comment(99, 13, day(3))]);
    expect(report).toMatchObject({ issues: 0, commentsCreated: 1, commentsUpdated: 1, commentsSkipped: 1 });
    expect((await w.commentsOf((await w.list())[0]!.id)).map((x) => x.body.split("\n\n")[1])).toEqual(["Edited", "Comment 12"]);
    await w.db.destroy();
  });

  it("gives a child that changed alone the parent copied earlier, and counts a parent it never saw", async () => {
    const w = await world();
    await w.run([issue(1), issue(2)]);
    const first = await w.run([issue(2, { parentExternalId: "1", updatedAt: day(4) }), issue(3, { parentExternalId: "77" })]);
    expect(first.report).toMatchObject({ parentsSet: 1, parentsMissing: 1 });
    const [parent, child] = await w.list();
    expect(child!.parent!.id).toBe(parent!.id);
    expect((await w.run([issue(2, { parentExternalId: "1", updatedAt: day(4) })])).report).toMatchObject({ parentsSet: 0, unchanged: 1 });
    await w.db.destroy();
  });

  it("counts an issue whose comments, or whose key over there, alone changed as updated", async () => {
    const w = await world();
    await w.run([issue(1), issue(2)]);
    expect((await w.run([issue(1), issue(2, { key: "#2-moved" })], [comment(1, 11, day(3))])).report).toMatchObject({ updated: 2, unchanged: 0, commentsCreated: 1 });
    await w.db.destroy();
  });

  it("counts an issue whose parent alone changed as updated", async () => {
    const w = await world();
    await w.run([issue(1), issue(2)]);
    expect((await w.run([issue(1), issue(2, { parentExternalId: "1", updatedAt: day(4) })])).report).toMatchObject({ updated: 1, unchanged: 1, parentsSet: 1 });
    await w.db.destroy();
  });

  it("keeps the author's name on what the sync user wrote, once their login is mapped", async () => {
    const w = await world();
    await w.run([issue(1)], [comment(1, 11, day(2))]);
    const { report } = await w.run([issue(1)], [comment(1, 11, day(2))], { userMap: { octo: "member" } });
    expect(report).toMatchObject({ updated: 0, unchanged: 1, commentsUpdated: 0 });
    const [one] = await w.list();
    expect(one!.description).toContain("by octo");
    expect((await w.commentsOf(one!.id))[0]!.body).toContain("by octo");
    // What they write from now on is theirs, and needs no name.
    await w.run([issue(1), issue(2)], [comment(1, 12, day(3))]);
    const [, two] = await w.list();
    expect(two).toMatchObject({ authorId: w.seed.memberId, description: "Body 2" });
    expect((await w.commentsOf(one!.id))[1]).toMatchObject({ authorId: w.seed.memberId, body: `> [Fake comment](${BASE}/issues/1#note-12)\n\nComment 12` });
    await w.db.destroy();
  });

  it("finds the mirror whatever case its project is asked for in", async () => {
    const w = await world();
    await w.run([issue(1)]);
    expect((await w.run([issue(1)], [], { source: "ACME/App" })).report).toMatchObject({ unchanged: 1 });
    await w.db.destroy();
  });

  it("sets aside what stamm cannot hold, says why, and writes the rest", async () => {
    const w = await world();
    const result = await w.run([issue(1), issue(2, { title: "x".repeat(501) }), issue(3)], [comment(1, 11, day(2)), comment(1, 12, day(2), { url: "not a url" })]);
    expect(result.report).toMatchObject({ created: 2, skipped: 2, commentsCreated: 1 });
    expect(Object.keys(result.skipped)).toEqual(["issue #2", "comment 12"]);
    expect(result.skipped["issue #2"]).toMatch(/^title: /);
    expect((await w.syncRuns())[0]).toMatchObject({ outcome: "succeeded" });
    // Once it changes into something stamm can hold, it is written.
    expect((await w.run([issue(2, { title: "Shorter", updatedAt: day(9) })])).report).toMatchObject({ created: 1, skipped: 0 });
    await w.db.destroy();
  });
});

describe("labels and milestones", () => {
  const bug = { externalId: "L1", name: "bug", color: "#d73a4a" };
  const v1 = { externalId: "M1", name: "v1", closed: false };

  it("are known by what the other system calls them: renamed, even in case alone, they stay the same here", async () => {
    const w = await world();
    await w.runChanges({ issues: [issue(1, { labels: [bug], milestone: v1 })], comments: [] });
    const [before] = await w.list();
    const { report } = await w.runChanges({ issues: [], comments: [], labels: [{ ...bug, name: "Bug" }], milestones: [{ ...v1, name: "V1.0" }] });
    expect(report).toMatchObject({ labelsCreated: 0, labelsUpdated: 1, milestonesCreated: 0, milestonesUpdated: 1 });
    const [after] = await w.list();
    expect(after!.labels!.map((l) => [l.id, l.name])).toEqual([[before!.labels![0]!.id, "Bug"]]);
    expect([after!.milestone!.id, after!.milestone!.name]).toEqual([before!.milestone!.id, "V1.0"]);
    await w.db.destroy();
  });

  it("told whole, go here when they are gone over there, and come off the issues that had them", async () => {
    const w = await world();
    const p = async () => (await w.project()).id;
    await w.runChanges({ issues: [issue(1, { labels: [bug], milestone: v1 })], comments: [], labels: [bug, { externalId: "L2", name: "kept" }], milestones: [v1] });
    const { report } = await w.runChanges({ issues: [], comments: [], labels: [{ externalId: "L2", name: "kept" }], milestones: [] });
    expect(report).toMatchObject({ labelsRemoved: 1, milestonesRemoved: 1 });
    expect((await w.b.listLabels({ actorId: w.A, projectId: await p(), pagination: { limit: 10 } })).items.map((l) => l.name)).toEqual(["kept"]);
    const [one] = await w.list();
    expect(one!.labels).toEqual([]);
    expect(one!.milestone ?? null).toBeNull();
    // Not told whole, nothing is taken away for what was not told.
    expect((await w.runChanges({ issues: [], comments: [] })).report).toMatchObject({ labelsRemoved: 0, milestonesRemoved: 0 });
    await w.db.destroy();
  });

  it("are not taken away for a list that lost one stamm could not hold", async () => {
    const w = await world();
    await w.runChanges({ issues: [issue(1, { labels: [bug] })], comments: [], labels: [bug] });
    const { report, skipped } = await w.runChanges({ issues: [], comments: [], labels: [{ externalId: "L9", name: "x".repeat(101) }] });
    expect(Object.keys(skipped)).toEqual(["label L9"]);
    expect(report).toMatchObject({ labelsRemoved: 0 });
    await w.db.destroy();
  });

  it("of the same name are two things when they are two over there", async () => {
    const w = await world();
    const mine = { externalId: "L5", name: "not planned", color: "#000000" };
    const state = { externalId: "state:not_planned", name: "not planned" };
    await w.runChanges({ issues: [issue(1, { labels: [mine] }), issue(2, { labels: [state] })], comments: [], labels: [mine, state] });
    const [one, two] = await w.list();
    expect(one!.labels![0]!.id).not.toBe(two!.labels![0]!.id);
    expect(one!.labels![0]!.color).toBe("#000000");
    await w.db.destroy();
  });
});

describe("what people may do here", () => {
  it("does not hold the sync back with a custom field required of everyone writing an issue", async () => {
    const w = await world();
    await w.b.createCustomFieldDefinition({ actorId: w.A, name: "Customer", fieldType: "string", constraints: {}, isRequired: true, scope: {} });
    expect((await w.run([issue(1)])).report).toMatchObject({ created: 1 });
    expect((await w.run([issue(1, { title: "Renamed", updatedAt: day(3) })])).report).toMatchObject({ updated: 1 });
    await w.db.destroy();
  });

  it("does not hold the sync back: a status made since, a role that lost its permissions, an author who left", async () => {
    const w = await world();
    const TODO = { name: "To Do", closed: false };
    await w.run([issue(1, { status: TODO })], [comment(1, 11, day(2), { author: "me" })], { userMap: { me: "member" } });
    const first = (await w.list())[0]!;

    // The workflow was last written before this status existed, and nobody can rewrite it in a mirror.
    await w.b.createStatus({ actorId: w.A, name: "Review", category: "in_progress", sortOrder: 99 });
    // A role that sees only its own issues, and may do nothing.
    const reader = await w.b.createRole({ actorId: w.A, name: "Reader", permissions: [], issuesVisibility: "own_or_assigned" });
    const projectId = (await w.project()).id;
    for (const m of (await w.b.listProjectMembers({ actorId: w.A, projectId, pagination: { limit: 50 } })).items) {
      await w.b.updateProjectMember({ actorId: w.A, projectId, userId: m.userId, roleIds: [reader.id] });
    }
    const second = await w.run([issue(1, { status: { name: "Review", closed: false }, updatedAt: day(4), title: "Renamed" }), issue(2, { author: "me" })], [comment(1, 12, day(3), { author: "me" })]);
    expect(second.report).toMatchObject({ created: 1, updated: 1, commentsCreated: 1 });
    expect((await w.statusNames()).get((await w.list())[0]!.statusId)).toBe("Review");

    // The comment's author is mapped to someone else now and has left the project.
    const other = await w.b.createUser({ actorId: w.A, login: "other", email: "other@example.com", displayName: "Other" });
    await w.b.setProjectVisibility({ actorId: w.A, projectId, visibility: "private" });
    await w.b.removeProjectMember({ actorId: w.A, projectId, userId: w.seed.memberId });
    const third = await w.run([], [comment(1, 11, day(2), { author: "me", body: "Edited", updatedAt: day(5) })], { userMap: { me: other.login } });
    expect(third.report).toMatchObject({ commentsUpdated: 1 });
    expect((await w.commentsOf(first.id))[0]).toMatchObject({ authorId: w.seed.memberId, body: expect.stringContaining("Edited") });
    await w.db.destroy();
  });
});

describe("what was taken away over there", () => {
  it("is taken away here: a milestone, dates, a parent; and a milestone or label that changed is brought up to date", async () => {
    const w = await world();
    const v1 = { externalId: "v1", name: "v1", closed: false };
    await w.run([issue(1), issue(2, { parentExternalId: "1", milestone: v1, startDate: "2026-01-10", dueDate: "2026-01-20", labels: [{ externalId: "bug", name: "bug", color: "#d73a4a" }] })]);
    const { report } = await w.run([
      issue(2, { updatedAt: day(6) }),
      issue(3, { milestone: { externalId: "v1", name: "v1", closed: true, dueDate: "2026-02-01", description: "First" }, labels: [{ externalId: "bug", name: "bug", color: "#000000", description: "Broken" }] }),
    ]);
    expect(report).toMatchObject({ updated: 1, created: 1, parentsRemoved: 1, parentsSet: 0, milestonesCreated: 0, milestonesUpdated: 1, labelsCreated: 0, labelsUpdated: 1 });
    const [, second, third] = await w.list();
    expect(second).not.toHaveProperty("milestone");
    expect(second).not.toHaveProperty("parent");
    expect(second!.labels).toEqual([]);
    expect(second!.schedule).not.toHaveProperty("dueDate");
    expect(second!.schedule).not.toHaveProperty("startDate");
    expect(third!.milestone).toMatchObject({ name: "v1", status: "closed", dueDate: "2026-02-01", description: "First" });
    expect(third!.labels).toMatchObject([{ name: "bug", color: "#000000", description: "Broken" }]);

    // A milestone told without a due date or description has none.
    expect((await w.run([issue(3, { milestone: v1, labels: [{ externalId: "bug", name: "bug", color: "#000000" }] })])).report).toMatchObject({ milestonesUpdated: 1, labelsUpdated: 1 });
    const reopened = (await w.list())[2]!;
    expect(reopened.milestone).toMatchObject({ status: "open" });
    expect(reopened.milestone).not.toHaveProperty("dueDate");
    expect(reopened.milestone!.description ?? "").toBe("");
    expect(reopened.labels![0]!.description ?? "").toBe("");
    // Nothing more to take: the same again changes nothing.
    expect((await w.run([issue(2, { updatedAt: day(6) }), issue(3, { milestone: v1, labels: [{ externalId: "bug", name: "bug", color: "#000000" }] })])).report).toMatchObject({ unchanged: 2, updated: 0, parentsRemoved: 0, milestonesUpdated: 0, labelsUpdated: 0 });
    await w.db.destroy();
  });

  it("moves parents around without passing through a loop", async () => {
    const w = await world();
    await w.run([issue(1), issue(2, { parentExternalId: "1" }), issue(3)]);
    // 1 goes under 2 while 2 goes from under 1 to under 3.
    const { report } = await w.run([issue(1, { parentExternalId: "2", updatedAt: day(5) }), issue(2, { parentExternalId: "3", updatedAt: day(5) }), issue(3)]);
    expect(report).toMatchObject({ parentsSet: 2, parentsRemoved: 0 });
    const [one, two, three] = await w.list();
    expect(one!.parent!.id).toBe(two!.id);
    expect(two!.parent!.id).toBe(three!.id);
    await w.db.destroy();
  });

  it("lets two issues change places as parent and child", async () => {
    const w = await world();
    await w.run([issue(1), issue(2, { parentExternalId: "1" })]);
    const { report } = await w.run([issue(1, { parentExternalId: "2", updatedAt: day(5) }), issue(2, { updatedAt: day(5) })]);
    expect(report).toMatchObject({ parentsRemoved: 1, parentsSet: 1 });
    const [one, two] = await w.list();
    expect(one!.parent!.id).toBe(two!.id);
    expect(two).not.toHaveProperty("parent");
    await w.db.destroy();
  });
});

describe("a run that fails", () => {
  it("in the middle of an issue leaves none of that issue behind", async () => {
    const w = await world();
    await w.run([issue(1)]);
    await expect(w.run([issue(2)], [comment(2, 21, day(3)), comment(2, 22, day(4), { body: "x".repeat(200_001) })])).rejects.toThrow();
    expect((await w.list()).map((i) => i.subject)).toEqual(["Issue 1"]);
    const mirrorId = (await w.b.getProjectMirror({ actorId: w.A, projectId: (await w.project()).id }))!.id;
    expect((await w.b.listExternalIssues({ actorId: w.A, mirrorId, pagination: { limit: 50 } })).items.map((e) => e.externalId)).toEqual(["1"]);
    expect((await w.b.listComments({ actorId: w.A, issues: { projectId: (await w.project()).id }, pagination: { limit: 50 } })).items).toEqual([]);
    expect((await w.syncRuns())[0]).toMatchObject({ outcome: "failed" });
    await w.db.destroy();
  });

  it("part way keeps what it wrote, records no cursor, and is made good by the next run from the last good cursor", async () => {
    const w = await world();
    await w.run([issue(1)]);
    const tooLong = "x".repeat(200_001);
    await expect(w.run([issue(2), issue(3, { body: tooLong }), issue(4)])).rejects.toThrow();
    expect((await w.list()).map((i) => i.subject)).toEqual(["Issue 1", "Issue 2"]);
    const [failed, good] = await w.syncRuns();
    expect(failed).toMatchObject({ outcome: "failed" });
    expect(failed).not.toHaveProperty("cursor");
    expect(failed!.error).toBeTruthy();
    // It says what it did before it failed, and not what it took back.
    expect(failed!.report).toMatchObject({ issues: 3, created: 1 });
    expect((await w.project()).mirror!.lastSyncedAt).toBe(good!.occurredAt);

    const { report } = await w.run([issue(2), issue(3), issue(4)]);
    expect(w.asked).toEqual([undefined, "cursor-1", "cursor-1"]);
    expect(report).toMatchObject({ created: 2, unchanged: 1 });
    expect((await w.list()).map((i) => i.subject)).toEqual(["Issue 1", "Issue 2", "Issue 3", "Issue 4"]);
    await w.db.destroy();
  });

  it("while reading is recorded too, with why", async () => {
    const w = await world();
    await w.run([issue(1)]);
    await expect(w.runUnreadable("rate limited")).rejects.toThrow("rate limited");
    expect((await w.syncRuns())[0]).toMatchObject({ outcome: "failed", error: "rate limited" });
    // Before there is a mirror there is nothing to record it on, and nothing is made.
    await expect(w.runUnreadable("rate limited", { project: "fresh" })).rejects.toThrow("rate limited");
    expect(await w.b.getProjectByIdentifier({ actorId: w.A, identifier: "fresh" })).toBeNull();
    await w.db.destroy();
  });
});

describe("a system with statuses, trackers and priorities of its own", () => {
  const NEW = { name: "New", closed: false }, DOING = { name: "In Progress", closed: false }, CLOSED = { name: "Closed", closed: true };
  const tracked = (over: Partial<Issue> = {}) => issue(1, {
    type: { name: "Feature" }, priority: { name: "Urgent" }, status: CLOSED, initialStatus: NEW, closedAt: day(7), updatedAt: day(7),
    statusChanges: [{ at: day(3), status: DOING }, { at: day(7), status: CLOSED }], ...over,
  });

  it("gets the statuses it lacks, and every change of status at the time it happened, between the comments", async () => {
    const w = await world();
    const { report } = await w.run([tracked()], [comment(1, 11, day(2)), comment(1, 12, day(5))]);
    expect(report).toMatchObject({ statusesCreated: 2, issueTypesCreated: 1, prioritiesCreated: 1 });
    const names = await w.statusNames();
    const statuses = (await w.b.listStatuses({ actorId: w.A, pagination: { limit: 100 } })).items;
    expect(statuses.filter((s) => ["New", "Closed"].includes(s.name)).map((s) => `${s.name} ${s.category}`).sort()).toEqual(["Closed done", "New todo"]);
    const [first] = await w.list();
    expect((await w.history(first!.id)).map((h) => [names.get(h.toStatusId), h.occurredAt])).toEqual([["New", at(1)], ["In Progress", at(3)], ["Closed", at(7)]]);
    expect((await w.b.getIssueType({ actorId: w.A, issueTypeId: first!.issueTypeId })).name).toBe("Feature");
    expect((await w.b.getPriority({ actorId: w.A, priorityId: first!.priorityId })).name).toBe("Urgent");

    // The whole history comes again with every change: only what is new is written.
    expect((await w.run([tracked()])).report).toMatchObject({ unchanged: 1, statusesCreated: 0 });
    const REOPENED = { name: "Reopened", closed: false };
    const later = tracked({ status: REOPENED, updatedAt: day(9), priority: { name: "Low" }, statusChanges: [{ at: day(3), status: DOING }, { at: day(7), status: CLOSED }, { at: day(9), status: REOPENED }] });
    expect((await w.run([later])).report).toMatchObject({ updated: 1, statusesCreated: 1 });
    const after = await w.statusNames();
    expect((await w.history(first!.id)).map((h) => [after.get(h.toStatusId), h.occurredAt])).toEqual([["New", at(1)], ["In Progress", at(3)], ["Closed", at(7)], ["Reopened", at(9)]]);
    expect((await w.b.getPriority({ actorId: w.A, priorityId: (await w.list())[0]!.priorityId })).name).toBe("Low");
    await w.db.destroy();
  });

  it("makes an open issue in the status it has when no history is given, and closes a closed one when it was closed", async () => {
    const w = await world();
    await w.run([issue(1, { status: DOING }), issue(2, { status: CLOSED, closedAt: day(4) })]);
    const names = await w.statusNames();
    const [open, closed] = await w.list();
    expect((await w.history(open!.id)).map((h) => names.get(h.toStatusId))).toEqual(["In Progress"]);
    expect((await w.history(closed!.id)).map((h) => [names.get(h.toStatusId), h.occurredAt])).toEqual([["To Do", at(2)], ["Closed", at(4)]]);
    await w.db.destroy();
  });
});
