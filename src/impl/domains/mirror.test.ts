import { describe, expect, it } from "vitest";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors.js";
import { createSqlBehaviors } from "../index.js";
import { ensureBootstrapped } from "../bootstrap.js";
import { createTestDb } from "../test-db.js";
import { SIMPLE_TOOLS } from "../../mcp/catalog.js";
import { toolAllowed } from "../../mcp/scope.js";

const page = { pagination: { limit: 100 } };
const SOURCE = "https://tracker.example/acme/widgets";

async function world() {
  const db = await createTestDb();
  let clock = "2026-01-01T00:00:00.000Z";
  const opts = { now: () => clock };
  const b = createSqlBehaviors(db, opts);
  const sync = createSqlBehaviors(db, { ...opts, sync: true });
  const s = (await ensureBootstrapped(b))!;
  const A = s.adminId;
  const project = await b.createProject({ actorId: A, identifier: "copy", name: "Copy", visibility: "private" });
  const mirror = await sync.createProjectMirror({ actorId: A, projectId: project.id, system: "github", sourceUrl: SOURCE, syncUserId: A });
  const base = { actorId: A, projectId: project.id, issueTypeId: s.issueTypeId, priorityId: s.priorityId, statusId: s.statusIds.todo };
  const issue = await sync.createIssue({ ...base, subject: "copied" });
  const ext = { actorId: A, mirrorId: mirror.id, issueId: issue.id, externalId: "1001", externalKey: "#7", externalUrl: `${SOURCE}/issues/7` };
  await sync.putExternalIssue(ext);
  return { db, b, sync, s, A, project, mirror, base, issue, ext, at: (t: string) => { clock = t; } };
}

describe("making a project a mirror", () => {
  it("is the sync's to do, and no one else's", async () => {
    const w = await world();
    const other = await w.b.createProject({ actorId: w.A, identifier: "other", name: "Other" });
    const args = { projectId: other.id, system: "redmine", sourceUrl: SOURCE, syncUserId: w.A };
    await expect(w.b.createProjectMirror({ actorId: w.A, ...args })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(w.b.putExternalIssue(w.ext)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(w.b.putExternalUser({ actorId: w.A, mirrorId: w.mirror.id, externalLogin: "octocat", userId: w.A })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(w.b.recordSyncRun({ actorId: w.A, mirrorId: w.mirror.id, outcome: "succeeded", report: {} })).rejects.toBeInstanceOf(ForbiddenError);
    const label = await w.sync.createLabel({ actorId: w.A, projectId: w.project.id, name: "bug", color: "#000000" });
    await expect(w.b.putExternalRef({ actorId: w.A, mirrorId: w.mirror.id, kind: "label", targetId: label.id, externalId: "1" })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await w.b.getProjectMirror({ actorId: w.A, projectId: other.id })).toBeNull();
    await w.db.destroy();
  });

  it("is refused for a project that is one already, or that has issues of its own", async () => {
    const w = await world();
    const again = { actorId: w.A, projectId: w.project.id, system: "github", sourceUrl: SOURCE, syncUserId: w.A };
    await expect(w.sync.createProjectMirror(again)).rejects.toBeInstanceOf(ConflictError);
    await expect(w.sync.createProjectMirror({ ...again, projectId: w.s.projectId })).resolves.toBeDefined();
    const used = await w.b.createProject({ actorId: w.A, identifier: "used", name: "Used" });
    await w.b.createIssue({ ...w.base, projectId: used.id, subject: "written here" });
    await expect(w.sync.createProjectMirror({ ...again, projectId: used.id })).rejects.toBeInstanceOf(ConflictError);
    await w.db.destroy();
  });

  it("exposes none of its writes as a tool, and its runs as one any key that reads the project may use", () => {
    const exposed = new Set(SIMPLE_TOOLS.map((t) => t.behavior));
    for (const name of ["createProjectMirror", "putExternalIssue", "putExternalComment", "putExternalUser", "putExternalRef", "recordSyncRun"]) expect(exposed, name).not.toContain(name);
    expect(SIMPLE_TOOLS.find((t) => t.name === "sync_run_list")?.annotations?.readOnlyHint).toBe(true);
    const runs = SIMPLE_TOOLS.find((t) => t.name === "sync_run_list")!;
    expect(toolAllowed({ projectIds: ["p"], readOnly: true }, { readOnly: true, reach: runs.reach })).toBe(true);
  });
});

describe("a reader of a mirrored project", () => {
  it("is told what it mirrors, and when it last synced", async () => {
    const w = await world();
    const get = () => w.b.getProject({ actorId: w.A, projectId: w.project.id });
    expect((await get()).mirror).toEqual({ system: "github", sourceUrl: SOURCE });
    w.at("2026-02-01T00:00:00.000Z");
    await w.sync.recordSyncRun({ actorId: w.A, mirrorId: w.mirror.id, outcome: "succeeded", cursor: "c1", report: { created: 1 } });
    w.at("2026-02-02T00:00:00.000Z");
    await w.sync.recordSyncRun({ actorId: w.A, mirrorId: w.mirror.id, outcome: "failed", report: {}, error: "rate limited" });
    const mirror = { system: "github", sourceUrl: SOURCE, lastSyncedAt: "2026-02-01T00:00:00.000Z" };
    expect((await get()).mirror).toEqual(mirror);
    expect((await w.b.getProjectByIdentifier({ actorId: w.A, identifier: "copy" }))!.mirror).toEqual(mirror);
    const listed = (await w.b.listProjects({ actorId: w.A, ...page })).items;
    expect(listed.find((p) => p.id === w.project.id)!.mirror).toEqual(mirror);
    expect(listed.find((p) => p.id === w.s.projectId)).not.toHaveProperty("mirror");
    await w.db.destroy();
  });

  it("is told where each issue comes from, through every read of it", async () => {
    const w = await world();
    const external = { system: "github", key: "#7", url: `${SOURCE}/issues/7` };
    expect((await w.b.getIssue({ actorId: w.A, issueId: w.issue.id })).external).toEqual(external);
    expect((await w.b.getIssueDetail({ actorId: w.A, issueId: w.issue.id })).external).toEqual(external);
    expect((await w.b.getIssueByKey({ actorId: w.A, key: `copy-${w.issue.number}` })).external).toEqual(external);
    expect((await w.b.listIssues({ actorId: w.A, filter: { projectId: w.project.id }, ...page })).items[0]!.external).toEqual(external);
    const native = await w.b.createIssue({ ...w.base, projectId: w.s.projectId, subject: "made here" });
    expect(await w.b.getIssue({ actorId: w.A, issueId: native.id })).not.toHaveProperty("external");
    await w.db.destroy();
  });

  it("sees the runs latest first, and nothing of a project they cannot read", async () => {
    const w = await world();
    for (const [at, outcome] of [["2026-02-01", "succeeded"], ["2026-02-03", "succeeded"], ["2026-02-02", "failed"]] as const) {
      w.at(`${at}T00:00:00.000Z`);
      await w.sync.recordSyncRun({ actorId: w.A, mirrorId: w.mirror.id, outcome, ...(outcome === "succeeded" ? { cursor: at } : { error: "boom" }), report: { created: 2 } });
    }
    const runs = (await w.b.listSyncRuns({ actorId: w.A, projectId: w.project.id, ...page })).items;
    expect(runs.map((r) => r.occurredAt.slice(0, 10))).toEqual(["2026-02-03", "2026-02-02", "2026-02-01"]);
    expect(runs[1]).toMatchObject({ outcome: "failed", error: "boom", report: { created: 2 } });
    expect(runs[1]).not.toHaveProperty("cursor");
    const ok = await w.b.listSyncRuns({ actorId: w.A, projectId: w.project.id, outcome: "succeeded", pagination: { limit: 1 } });
    expect(ok.items.map((r) => r.cursor)).toEqual(["2026-02-03"]);
    expect((await w.b.listSyncRuns({ actorId: w.A, projectId: w.project.id, outcome: "succeeded", pagination: { limit: 1, cursor: ok.nextCursor } })).items.map((r) => r.cursor)).toEqual(["2026-02-01"]);
    await expect(w.b.listSyncRuns({ actorId: w.s.memberId, projectId: w.project.id, ...page })).rejects.toBeInstanceOf(NotFoundError);
    await expect(w.b.listExternalIssues({ actorId: w.s.memberId, mirrorId: w.mirror.id, ...page })).rejects.toBeInstanceOf(NotFoundError);
    await w.db.destroy();
  });
});

describe("what a copy stands for", () => {
  it("is one thing over there for one thing here", async () => {
    const w = await world();
    const second = await w.sync.createIssue({ ...w.base, subject: "another" });
    await expect(w.sync.putExternalIssue({ ...w.ext, issueId: second.id })).rejects.toBeInstanceOf(ConflictError);
    // Said again of the same issue, it corrects what was said.
    const moved = await w.sync.putExternalIssue({ ...w.ext, externalKey: "#8", externalUrl: `${SOURCE}/issues/8` });
    expect((await w.b.listExternalIssues({ actorId: w.A, mirrorId: w.mirror.id, ...page })).items).toEqual([moved]);
    const elsewhere = await w.b.createIssue({ ...w.base, projectId: w.s.projectId, subject: "not in the mirror" });
    await expect(w.sync.putExternalIssue({ ...w.ext, externalId: "2", issueId: elsewhere.id })).rejects.toBeInstanceOf(NotFoundError);
    await w.db.destroy();
  });

  it("covers comments, listed by issue, and who is who", async () => {
    const w = await world();
    const other = await w.sync.createIssue({ ...w.base, subject: "another" });
    const c1 = await w.sync.createComment({ actorId: w.A, issueId: w.issue.id, body: "one" });
    const c2 = await w.sync.createComment({ actorId: w.A, issueId: other.id, body: "two" });
    await w.sync.putExternalComment({ actorId: w.A, mirrorId: w.mirror.id, commentId: c1.id, externalId: "c-1", externalUrl: `${SOURCE}/issues/7#c1` });
    await w.sync.putExternalComment({ actorId: w.A, mirrorId: w.mirror.id, commentId: c2.id, externalId: "c-2", externalUrl: `${SOURCE}/issues/9#c2` });
    const of = (issueId: string) => w.b.listExternalComments({ actorId: w.A, mirrorId: w.mirror.id, issueId, ...page }).then((p) => p.items.map((c) => c.externalId));
    expect(await of(w.issue.id)).toEqual(["c-1"]);
    expect(await of(other.id)).toEqual(["c-2"]);
    await w.sync.putExternalUser({ actorId: w.A, mirrorId: w.mirror.id, externalLogin: "octocat", userId: w.s.memberId });
    await w.sync.putExternalUser({ actorId: w.A, mirrorId: w.mirror.id, externalLogin: "octocat", userId: w.A });
    expect((await w.b.listExternalUsers({ actorId: w.A, mirrorId: w.mirror.id, ...page })).items.map((u) => [u.externalLogin, u.userId])).toEqual([["octocat", w.A]]);
    await w.db.destroy();
  });
});

describe("a label or milestone over there", () => {
  it("is one thing here at a time, in the mirror's own project", async () => {
    const w = await world();
    const make = (name: string) => w.sync.createLabel({ actorId: w.A, projectId: w.project.id, name, color: "#000000" });
    const [old, fresh] = [await make("old"), await make("fresh")];
    const put = (targetId: string) => w.sync.putExternalRef({ actorId: w.A, mirrorId: w.mirror.id, kind: "label", targetId, externalId: "7" });
    await put(old.id);
    await put(fresh.id);
    const refs = await w.b.listExternalRefs({ actorId: w.A, mirrorId: w.mirror.id, kind: "label", pagination: { limit: 10 } });
    expect(refs.items.map((r) => [r.targetId, r.externalId])).toEqual([[fresh.id, "7"]]);
    const elsewhere = await w.sync.createLabel({ actorId: w.A, projectId: w.s.projectId, name: "x", color: "#000000" });
    await expect(put(elsewhere.id)).rejects.toBeInstanceOf(NotFoundError);
    await w.db.destroy();
  });
});
