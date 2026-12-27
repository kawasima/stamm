import { describe, expect, it } from "vitest";
import { ForbiddenError, ValidationError } from "../errors.js";
import { createSqlBehaviors } from "../index.js";
import { world, type W } from "../test-world.js";

async function line(w: W, projectId = w.pub) {
  const make = (subject: string) => w.b.createIssue({ actorId: w.A, projectId, issueTypeId: w.s.issueTypeId, priorityId: w.s.priorityId, subject });
  const dates = async (issueId: string) => {
    const s = (await w.b.getIssueDetail({ actorId: w.A, issueId })).schedule;
    return [s?.startDate ?? null, s?.dueDate ?? null];
  };
  const plan = (issueId: string, startDate?: string, dueDate?: string) => w.b.setIssueSchedule({ actorId: w.A, issueId, ...(startDate ? { startDate } : {}), ...(dueDate ? { dueDate } : {}) });
  return { make, dates, plan };
}

describe("an issue that follows another", () => {
  it("starts the day after the other ends, delay days later, keeping how long it takes", async () => {
    const w = await world();
    const { make, dates, plan } = await line(w);
    const [a, b] = [await make("a"), await make("b")];
    await plan(a.id, "2026-03-01", "2026-03-10");
    await plan(b.id, "2026-03-05", "2026-03-08");
    await w.b.createIssueRelation({ actorId: w.A, issueId: a.id, relatedIssueId: b.id, relationType: "precedes", delay: 2 });
    expect(await dates(b.id)).toEqual(["2026-03-13", "2026-03-16"]);
    const history = (await w.b.listIssueScheduleHistory({ actorId: w.A, issueId: b.id, pagination: { limit: 10 } })).items;
    expect(history.at(-1)).toMatchObject({ fromStartDate: "2026-03-05", toStartDate: "2026-03-13", fromDueDate: "2026-03-08", toDueDate: "2026-03-16", userId: w.A });
    await w.db.destroy();
  });

  it("moves with it down the line, however each relation says it, and is never pulled earlier", async () => {
    const w = await world();
    const { make, dates, plan } = await line(w);
    const [a, b, c] = [await make("a"), await make("b"), await make("c")];
    await plan(a.id, undefined, "2026-03-10");
    await plan(b.id, "2026-03-11", "2026-03-12");
    await plan(c.id, "2026-03-20");
    await w.b.createIssueRelation({ actorId: w.A, issueId: a.id, relatedIssueId: b.id, relationType: "precedes" });
    await w.b.createIssueRelation({ actorId: w.A, issueId: c.id, relatedIssueId: b.id, relationType: "follows" });
    expect(await dates(b.id)).toEqual(["2026-03-11", "2026-03-12"]);
    await plan(a.id, undefined, "2026-03-25");
    expect(await dates(b.id)).toEqual(["2026-03-26", "2026-03-27"]);
    expect(await dates(c.id)).toEqual(["2026-03-28", null]);
    await plan(a.id, undefined, "2026-03-01");
    expect(await dates(b.id)).toEqual(["2026-03-26", "2026-03-27"]);
    await w.db.destroy();
  });

  it("gets a start when it has none, and a due date that would come first moves up to it", async () => {
    const w = await world();
    const { make, dates, plan } = await line(w);
    const [a, b, c] = [await make("a"), await make("b"), await make("c")];
    await plan(a.id, "2026-03-01", "2026-03-10");
    await plan(c.id, undefined, "2026-03-05");
    await w.b.createIssueRelation({ actorId: w.A, issueId: a.id, relatedIssueId: b.id, relationType: "precedes" });
    await w.b.createIssueRelation({ actorId: w.A, issueId: a.id, relatedIssueId: c.id, relationType: "precedes" });
    expect(await dates(b.id)).toEqual(["2026-03-11", null]);
    expect(await dates(c.id)).toEqual(["2026-03-11", "2026-03-11"]);
    await w.db.destroy();
  });

  it("is refused when it would come after itself, however far round", async () => {
    const w = await world();
    const { make } = await line(w);
    const [a, b, c] = [await make("a"), await make("b"), await make("c")];
    await w.b.createIssueRelation({ actorId: w.A, issueId: a.id, relatedIssueId: b.id, relationType: "precedes" });
    await w.b.createIssueRelation({ actorId: w.A, issueId: b.id, relatedIssueId: c.id, relationType: "precedes" });
    await expect(w.b.createIssueRelation({ actorId: w.A, issueId: a.id, relatedIssueId: c.id, relationType: "follows" })).rejects.toBeInstanceOf(ValidationError);
    await expect(w.b.createIssueRelation({ actorId: w.A, issueId: a.id, relatedIssueId: a.id, relationType: "precedes" })).rejects.toBeInstanceOf(ValidationError);
    await w.db.destroy();
  });

  it("takes being able to change the one that comes after", async () => {
    const w = await world();
    const { dates, plan } = await line(w);
    // The outsider may change issues of the private project, and only read the public one.
    const role = (await w.b.listRoles({ actorId: w.A, pagination: { limit: 10 } })).items[0]!;
    await w.b.addProjectMember({ actorId: w.A, projectId: w.priv, userId: w.outsider.id, roleIds: [role.id] });
    await plan(w.inPriv.id, undefined, "2026-03-10");
    await plan(w.shown.id, "2026-03-01");
    await expect(w.b.createIssueRelation({ actorId: w.outsider.id, issueId: w.inPriv.id, relatedIssueId: w.shown.id, relationType: "precedes" })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await dates(w.shown.id)).toEqual(["2026-03-01", null]);
    await w.db.destroy();
  });

  it("in a mirrored project stays as the other system has it", async () => {
    const w = await world();
    const { make, dates, plan } = await line(w);
    const a = await make("a");
    const sync = createSqlBehaviors(w.db, { sync: true });
    const mirrorProject = await w.b.createProject({ actorId: w.A, identifier: "copy", name: "Copy" });
    await sync.createProjectMirror({ actorId: w.A, projectId: mirrorProject.id, system: "github", sourceUrl: "https://github.com/acme/app", syncUserId: w.A });
    const copied = await sync.createIssue({ actorId: w.A, projectId: mirrorProject.id, issueTypeId: w.s.issueTypeId, priorityId: w.s.priorityId, subject: "copied" });
    await sync.setIssueSchedule({ actorId: w.A, issueId: copied.id, startDate: "2026-03-01" });
    // Only the sync could put a copy after an issue here; nobody else may change it.
    await expect(w.b.createIssueRelation({ actorId: w.A, issueId: a.id, relatedIssueId: copied.id, relationType: "precedes" })).rejects.toThrow(/mirrors/);
    await sync.createIssueRelation({ actorId: w.A, issueId: a.id, relatedIssueId: copied.id, relationType: "precedes" });
    await plan(a.id, undefined, "2026-04-01");
    expect(await dates(copied.id)).toEqual(["2026-03-01", null]);
    await w.db.destroy();
  });

  it("cannot be made to stop anyone setting the dates of the issue it follows", async () => {
    const w = await world();
    const { make, dates, plan } = await line(w);
    const [a, b, c] = [await make("a"), await make("b"), await make("c")];
    // A delay no plan has is refused outright.
    await expect(w.b.createIssueRelation({ actorId: w.A, issueId: a.id, relatedIssueId: b.id, relationType: "precedes", delay: 1_000_000_000 })).rejects.toThrow();
    // A date pushed past what a date can be leaves the follower where it is, and the first issue still moves.
    await w.b.createIssueRelation({ actorId: w.A, issueId: a.id, relatedIssueId: c.id, relationType: "precedes", delay: 3650 });
    await plan(a.id, undefined, "9995-01-01");
    expect(await dates(a.id)).toEqual([null, "9995-01-01"]);
    expect(await dates(c.id)).toEqual([null, null]);
    await w.db.destroy();
  });
});

