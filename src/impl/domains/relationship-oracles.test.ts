import { describe, expect, it } from "vitest";
import { createSqlBehaviors } from "../index.js";
import { world } from "../test-world.js";

/** A filter naming something the caller cannot read tells them nothing of what hangs from it. */
describe("a filter on what hangs from something hidden", () => {
  it("finds no issue under a parent the caller cannot read", async () => {
    const w = await world();
    // `shown` is public; its parent is private.
    const search = (actorId: string) => w.b.listIssues({ actorId, filter: { parentIssueId: w.privateIssue.id }, pagination: { limit: 10 } });
    expect((await search(w.A)).items.map((i) => i.id)).toEqual([w.shown.id]);
    expect((await search(w.outsider.id)).items).toEqual([]);
    const comments = await w.b.listComments({ actorId: w.outsider.id, issues: { parentIssueId: w.privateIssue.id }, pagination: { limit: 10 } });
    expect(comments.items).toEqual([]);
    await w.db.destroy();
  });

  it("finds no project under a parent the caller cannot read", async () => {
    const w = await world();
    await w.b.setProjectParent({ actorId: w.A, childProjectId: w.pub, parentProjectId: w.priv });
    const list = (actorId: string) => w.b.listProjects({ actorId, parentProjectId: w.priv, pagination: { limit: 10 } });
    expect((await list(w.A)).items.map((p) => p.id)).toEqual([w.pub]);
    expect((await list(w.outsider.id)).items).toEqual([]);
    await w.db.destroy();
  });
});

describe("taking oneself off an issue's watchers", () => {
  it("stays inside the projects a key is limited to", async () => {
    const w = await world();
    await w.b.watchIssue({ actorId: w.insider.id, issueId: w.inPriv.id });
    const watching = async () => (await w.b.listIssueWatchers({ actorId: w.A, issueId: w.inPriv.id })).watchers.some((x) => x.userId === w.insider.id);
    await createSqlBehaviors(w.db, { scope: { projectIds: [w.pub] } }).unwatchIssue({ actorId: w.insider.id, issueId: w.inPriv.id });
    expect(await watching()).toBe(true);
    await w.b.unwatchIssue({ actorId: w.insider.id, issueId: w.inPriv.id });
    expect(await watching()).toBe(false);
    await w.db.destroy();
  });
});
