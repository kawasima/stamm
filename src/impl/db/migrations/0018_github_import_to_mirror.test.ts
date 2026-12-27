import { describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import { makeSqlite } from "../dialects.js";
import { migrateToLatest, migratorFor } from "../migrate.js";
import { createSqlBehaviors } from "../../index.js";
import { ensureBootstrapped } from "../../bootstrap.js";
import { MirrorReadOnlyError } from "../../errors.js";
import type { Database } from "../schema.js";
import { runSync } from "../../../sync/apply.js";
import { githubConnector, type GitHubComment, type GitHubIssue } from "../../../sync/connectors/github.js";

const to = async (db: Kysely<any>, name: string) => { const { error } = await migratorFor(db).migrateTo(name); if (error) throw error; };
const BEFORE = "0017_mirrors";
/**
 * The schema before 0018, written to by today's code. That code also records the order of
 * recording, which 0020 brings: a stand-in table takes it, and goes before migrating up.
 */
const before = async (db: Kysely<any>) => {
  await to(db, BEFORE);
  await db.schema.createTable("activity_sequence").ifNotExists().addColumn("seq", "integer", (c) => c.primaryKey().autoIncrement()).addColumn("activity_id", "text", (c) => c.notNull()).execute();
};
const latest = async (db: Kysely<any>) => {
  await db.schema.dropTable("activity_sequence").ifExists().execute();
  await migrateToLatest(db);
};
const page = { pagination: { limit: 100 } };
const REPO = "acme/app";
const url = (n: number) => `https://github.com/${REPO}/issues/${n}`;
const marker = (n: number, id: number, by = "") => `> [GitHub comment](${url(n)}#issuecomment-${id})${by}`;

/** GitHub as it is, and a database holding what `stamm-import-github` made of it with `--map me=member`. */
async function imported() {
  const raw = makeSqlite() as unknown as Kysely<any>;
  await before(raw);
  const db = raw as unknown as Kysely<Database>;
  let clock: string | undefined;
  const now = () => clock ?? "2026-06-01T00:00:00.000Z";
  const b = createSqlBehaviors(db, { now });
  const s = (await ensureBootstrapped(b))!;
  const A = s.adminId;
  const role = (await b.listRoles({ actorId: A, ...page })).items.find((r) => r.name === "Member")!;
  const project = await b.createProject({ actorId: A, identifier: "app", name: REPO, description: `Imported from https://github.com/${REPO}` });
  const field = await b.createCustomFieldDefinition({ actorId: A, name: "GitHub URL", fieldType: "url", constraints: {}, scope: { projectIds: [project.id] } });
  const importer = await b.createUser({ actorId: A, login: "github-import", email: "github-import@stamm.local", displayName: "GitHub import" });
  for (const userId of [importer.id, s.memberId]) await b.addProjectMember({ actorId: A, projectId: project.id, userId, roleIds: [role.id] });
  const statuses = Object.values(s.statusIds);
  await b.setDefaultStatus({ actorId: A, projectId: project.id, issueTypeId: s.issueTypeId, statusId: s.statusIds.todo });
  await b.setWorkflowTransitions({ actorId: A, projectId: project.id, issueTypeId: s.issueTypeId, transitions: statuses.flatMap((f) => statuses.filter((x) => x !== f).map((x) => ({ fromStatusId: f, toStatusId: x, roleIds: [] }))) });
  const bug = await b.createLabel({ actorId: A, projectId: project.id, name: "bug", color: "#d73a4a" });

  const base = { projectId: project.id, issueTypeId: s.issueTypeId, priorityId: s.priorityId, statusId: s.statusIds.todo };
  const make = async (n: number, actorId: string, description: string, labelIds: string[] = []) => {
    clock = `2026-01-0${n}T00:00:00.000Z`;
    return b.createIssue({ ...base, actorId, subject: `Issue ${n}`, description, customFields: [{ fieldId: field.id, value: url(n) }], labelIds });
  };
  const one = await make(1, importer.id, `> [${REPO}#1](${url(1)}) by octo\n\nBody 1`, [bug.id]);
  const two = await make(2, s.memberId, "Body 2");
  clock = "2026-01-05T00:00:00.000Z";
  await b.transitionIssueStatus({ actorId: importer.id, issueId: one.id, toStatusId: s.statusIds.done });
  await b.setIssueParent({ actorId: importer.id, childIssueId: two.id, parentIssueId: one.id });
  clock = "2026-01-03T00:00:00.000Z";
  const byOcto = await b.createComment({ actorId: importer.id, issueId: one.id, body: `${marker(1, 11, " by octo")}\n\nComment 11` });
  clock = "2026-01-04T00:00:00.000Z";
  const byMe = await b.createComment({ actorId: s.memberId, issueId: two.id, body: `${marker(2, 12)}\n\nComment 12` });
  clock = undefined;

  const gh = (n: number, over: Partial<GitHubIssue> = {}): GitHubIssue => ({
    number: n, html_url: url(n), repository_url: `https://api.github.com/repos/${REPO}`, title: `Issue ${n}`, body: `Body ${n}`, state: "open", state_reason: null,
    created_at: `2026-01-0${n}T00:00:00Z`, updated_at: `2026-01-0${n}T00:00:00Z`, closed_at: null,
    user: { login: "octo" }, assignees: [], labels: [], milestone: null, ...over,
  });
  const ghComment = (n: number, id: number, at: string, login: string): GitHubComment => ({
    html_url: `${url(n)}#issuecomment-${id}`, issue_url: `https://api.github.com/repos/${REPO}/issues/${n}`, body: `Comment ${id}`, created_at: at, updated_at: at, user: { login },
  });
  const github = {
    issues: [
      gh(1, { state: "closed", state_reason: "completed", closed_at: "2026-01-05T00:00:00Z", labels: [{ id: 5, name: "bug", color: "d73a4a", description: null }] }),
      gh(2, { user: { login: "Me" }, parent_issue_url: `https://api.github.com/repos/${REPO}/issues/1` }),
    ],
    comments: [ghComment(1, 11, "2026-01-03T00:00:00Z", "octo"), ghComment(2, 12, "2026-01-04T00:00:00Z", "Me")],
  };
  const sync = (opts: { userMap?: Record<string, string>; dryRun?: boolean } = {}) => {
    const read = async <T>(path: string): Promise<T[]> =>
      (path.includes("/issues/comments") ? github.comments : path.includes("/labels") ? [{ id: 5, name: "bug", color: "d73a4a", description: null }] : path.includes("/milestones") ? [] : github.issues) as T[];
    return runSync({ behaviors: createSqlBehaviors(db, { now, silent: true, sync: true }), setClock: (t) => { clock = t; } }, githubConnector(read), { source: REPO, project: "app", ...opts });
  };
  // The label GitHub's "not planned" stands for is made by the first run that reads every label; it is no change to what was imported.
  const state = async () => JSON.stringify(await Promise.all(["issues", "comments", "issue_labels", "issue_parents", "issue_status_changes", "activity_entries", "labels"]
    .map((t) => raw.selectFrom(t).selectAll().orderBy("id").execute().then((rows) => (t === "labels" ? rows.filter((r) => r.name !== "not planned") : rows)))));
  return { raw, db, b, s, A, project, field, importer, one, two, byOcto, byMe, github, sync, state };
}

describe("0018 a GitHub import becomes a mirror", () => {
  it("moves what each issue and comment stands for to the mirror, and removes the field", async () => {
    const w = await imported();
    const bodies = (await w.b.listComments({ actorId: w.A, issues: { projectId: w.project.id }, ...page })).items.map((c) => c.body);
    await latest(w.raw);

    expect((await w.b.getProject({ actorId: w.A, projectId: w.project.id })).mirror).toEqual({ system: "github", sourceUrl: `https://github.com/${REPO}` });
    expect((await w.b.getProjectMirror({ actorId: w.A, projectId: w.project.id }))!.syncUserId).toBe(w.importer.id);
    const issues = (await w.b.listIssues({ actorId: w.A, filter: { projectId: w.project.id }, sortBy: "number", ...page })).items;
    expect(issues.map((i) => i.external)).toEqual([1, 2].map((n) => ({ system: "github", key: `${REPO}#${n}`, url: url(n) })));
    expect(issues.map((i) => i.customFields)).toEqual([[], []]);
    expect((await w.b.listCustomFieldDefinitions({ actorId: w.A, ...page })).items).toEqual([]);
    const mirrorId = (await w.b.getProjectMirror({ actorId: w.A, projectId: w.project.id }))!.id;
    const refs = async (issueId: string) => (await w.b.listExternalComments({ actorId: w.A, mirrorId, issueId, ...page })).items.map((c) => [c.commentId, c.externalId, c.externalUrl]);
    expect(await refs(w.one.id)).toEqual([[w.byOcto.id, "11", `${url(1)}#issuecomment-11`]]);
    expect(await refs(w.two.id)).toEqual([[w.byMe.id, "12", `${url(2)}#issuecomment-12`]]);
    expect((await w.b.listComments({ actorId: w.A, issues: { projectId: w.project.id }, ...page })).items.map((c) => c.body)).toEqual(bodies);
    await expect(w.b.createComment({ actorId: w.A, issueId: w.one.id, body: "by hand" })).rejects.toBeInstanceOf(MirrorReadOnlyError);
    await w.raw.destroy();
  });

  it("leaves a project the sync then finds nothing to change in, given who is who once", async () => {
    const w = await imported();
    await latest(w.raw);
    const before = await w.state();
    const dry = await w.sync({ userMap: { me: "member" }, dryRun: true });
    expect(dry.report).toMatchObject({ issues: 2, existing: 2, created: 0, updated: 0, unchanged: 2, commentsCreated: 0, commentsUpdated: 0, parentsSet: 0, labelsCreated: 1, labelsUpdated: 0, labelsRemoved: 0 });
    const { report } = await w.sync({ userMap: { me: "member" } });
    expect(report).toMatchObject({ created: 0, updated: 0, unchanged: 2, commentsCreated: 0, commentsUpdated: 0, parentsSet: 0 });
    expect((await w.state()) === before).toBe(true);
    // Kept from then on.
    expect((await w.sync()).report).toMatchObject({ updated: 0, unchanged: 2 });
    await w.raw.destroy();
  });

  it("does not take a hand-written comment for a copy, however it starts", async () => {
    const w = await imported();
    const elsewhere = await w.b.createComment({ actorId: w.s.memberId, issueId: w.one.id, body: `${marker(2, 12)}\n\nquoting the other issue` });
    const pasted = await w.b.createComment({ actorId: w.s.memberId, issueId: w.one.id, body: `${marker(1, 11, " by octo")}\n\nComment 11, pasted` });
    const foreign = await w.b.createComment({ actorId: w.s.memberId, issueId: w.one.id, body: "> [GitHub comment](https://example.com/x#issuecomment-9)\n\nnot GitHub" });
    await latest(w.raw);
    const mirrorId = (await w.b.getProjectMirror({ actorId: w.A, projectId: w.project.id }))!.id;
    const copied = (await w.b.listExternalComments({ actorId: w.A, mirrorId, issueId: w.one.id, ...page })).items.map((c) => c.commentId);
    expect(copied).toEqual([w.byOcto.id]);
    for (const c of [elsewhere, pasted, foreign]) expect(copied).not.toContain(c.id);
    // The sync leaves them alone, and does not copy comment 11 a second time.
    expect((await w.sync({ userMap: { me: "member" } })).report).toMatchObject({ commentsCreated: 0, commentsUpdated: 0 });
    expect((await w.b.getComment({ actorId: w.A, commentId: pasted.id })).body).toContain("pasted");
    await w.raw.destroy();
  });

  it("touches nothing that is not an import: no import user, a field of the same name on its own, or one shared by projects", async () => {
    const w = await imported();
    const own = await w.b.createProject({ actorId: w.A, identifier: "own", name: "Own" });
    const sameName = await w.b.createCustomFieldDefinition({ actorId: w.A, name: "GitHub URL", fieldType: "url", constraints: {}, scope: { projectIds: [own.id] } });
    await w.b.createIssue({ actorId: w.A, projectId: own.id, issueTypeId: w.s.issueTypeId, priorityId: w.s.priorityId, statusId: w.s.statusIds.todo, subject: "mine", customFields: [{ fieldId: sameName.id, value: "https://example.com/not-an-issue" }] });
    const shared = await w.b.createCustomFieldDefinition({ actorId: w.A, name: "GitHub URL", fieldType: "url", constraints: {}, scope: { projectIds: [own.id, w.s.projectId] } });
    await latest(w.raw);
    expect((await w.b.listCustomFieldDefinitions({ actorId: w.A, ...page })).items.map((f) => f.id).sort()).toEqual([sameName.id, shared.id].sort());
    expect(await w.b.getProjectMirror({ actorId: w.A, projectId: own.id })).toBeNull();

    const none = makeSqlite() as unknown as Kysely<any>;
    await before(none);
    const b = createSqlBehaviors(none as unknown as Kysely<Database>);
    const s = (await ensureBootstrapped(b))!;
    await b.createCustomFieldDefinition({ actorId: s.adminId, name: "GitHub URL", fieldType: "url", constraints: {}, scope: { projectIds: [s.projectId] } });
    await latest(none);
    expect((await b.listCustomFieldDefinitions({ actorId: s.adminId, ...page })).items).toHaveLength(1);
    expect(await b.getProjectMirror({ actorId: s.adminId, projectId: s.projectId })).toBeNull();
    await w.raw.destroy();
    await none.destroy();
  });

  it("gives the field and its values back on the way down", async () => {
    const w = await imported();
    await latest(w.raw);
    await before(w.raw);
    const fields = (await w.b.listCustomFieldDefinitions({ actorId: w.A, ...page })).items;
    expect(fields).toMatchObject([{ name: "GitHub URL", fieldType: "url", scope: { projectIds: [w.project.id] } }]);
    const issues = (await w.b.listIssues({ actorId: w.A, filter: { projectId: w.project.id }, sortBy: "number", ...page })).items;
    expect(issues.map((i) => i.customFields)).toEqual([1, 2].map((n) => [{ fieldId: fields[0]!.id, value: url(n) }]));
    expect(await w.b.getProjectMirror({ actorId: w.A, projectId: w.project.id })).toBeNull();
    await w.b.createComment({ actorId: w.A, issueId: w.one.id, body: "writable again" });
    await w.raw.destroy();
  });
});
