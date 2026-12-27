import { describe, expect, it } from "vitest";
import { createSqlBehaviors } from "../index.js";
import { world } from "../test-world.js";

describe("following what is recorded", () => {
  it("starts from now, then gives what was recorded after, in the order it was recorded", async () => {
    const w = await world();
    const start = await w.b.listNewActivity({ actorId: w.A });
    expect(start.items).toEqual([]);
    const made = await w.b.createIssue({ actorId: w.A, projectId: w.pub, issueTypeId: w.s.issueTypeId, priorityId: w.s.priorityId, subject: "now" });
    // Written later, but happened long ago: the sync writes like this.
    const past = createSqlBehaviors(w.db, { now: () => "2020-01-01T00:00:00.000Z", sync: true, silent: true });
    const old = await past.createIssue({ actorId: w.A, projectId: w.pub, issueTypeId: w.s.issueTypeId, priorityId: w.s.priorityId, subject: "old" });
    const next = await w.b.listNewActivity({ actorId: w.A, after: start.cursor });
    expect(next.items.map((i) => [i.entry.targetId, i.entry.action])).toEqual([[made.id, "created"], [old.id, "created"]]);
    expect(next.cursor).toBe(next.items.at(-1)!.cursor);
    expect((await w.b.listNewActivity({ actorId: w.A, after: next.cursor })).items).toEqual([]);
    await w.db.destroy();
  });

  it("leaves out what the reader may not read, and moves past it", async () => {
    const w = await world();
    const start = await w.b.listNewActivity({ actorId: w.outsider.id });
    await w.b.createIssue({ actorId: w.A, projectId: w.priv, issueTypeId: w.s.issueTypeId, priorityId: w.s.priorityId, subject: "hidden" });
    const next = await w.b.listNewActivity({ actorId: w.outsider.id, after: start.cursor });
    expect(next.items).toEqual([]);
    expect(Number(next.cursor)).toBeGreaterThan(Number(start.cursor));
    // A key limited to a project sees only its project, whoever holds it.
    const scoped = createSqlBehaviors(w.db, { scope: { projectIds: [w.pub] } });
    const s0 = await scoped.listNewActivity({ actorId: w.A });
    await w.b.createIssue({ actorId: w.A, projectId: w.priv, issueTypeId: w.s.issueTypeId, priorityId: w.s.priorityId, subject: "elsewhere" });
    const seen = await w.b.createIssue({ actorId: w.A, projectId: w.pub, issueTypeId: w.s.issueTypeId, priorityId: w.s.priorityId, subject: "here" });
    expect((await scoped.listNewActivity({ actorId: w.A, after: s0.cursor })).items.map((i) => i.entry.targetId)).toEqual([seen.id]);
    await w.db.destroy();
  });

  it("gives a page at a time, each resuming where the last stopped", async () => {
    const w = await world();
    const start = await w.b.listNewActivity({ actorId: w.A });
    for (let n = 0; n < 5; n++) await w.b.createIssue({ actorId: w.A, projectId: w.pub, issueTypeId: w.s.issueTypeId, priorityId: w.s.priorityId, subject: `n${n}` });
    const seen: string[] = [];
    let cursor = start.cursor;
    for (let page = 0; page < 10; page++) {
      const got = await w.b.listNewActivity({ actorId: w.A, after: cursor, limit: 2 });
      seen.push(...got.items.map((i) => i.entry.id));
      if (got.cursor === cursor) break;
      cursor = got.cursor;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    await w.db.destroy();
  });
});
