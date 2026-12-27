import { describe, it, expect } from "vitest";
import { connect, stubBehaviors, validIssue } from "./test-helpers.js";

describe("issue_update (compound fan-out)", () => {
  it("dispatches only the satellites that were supplied, then returns the hydrated issue", async () => {
    const seen: Record<string, unknown> = {};
    const client = await connect(
      stubBehaviors({
        updateIssue: async (args) => {
          seen.updateIssue = args;
          return validIssue;
        },
        setIssueLabels: async (args) => {
          seen.setIssueLabels = args;
          return { labels: [] };
        },
        setIssueMilestone: async (args) => {
          seen.setIssueMilestone = args;
          return { id: "im1", issueId: "i1", milestoneId: "m1" };
        },
        getIssueDetail: async (args) => {
          seen.getIssueDetail = args;
          return { ...validIssue, assignees: [], labels: [], watchers: [], relations: [] };
        },
      }),
    );

    const result = await client.callTool({
      name: "issue_update",
      arguments: {
        actorId: "u1",
        issueId: "i1",
        subject: "Renamed",
        labelIds: ["l1", "l2"],
        milestoneId: "m1",
      },
    });

    // core fields routed to updateIssue
    expect(seen.updateIssue).toMatchObject({ actorId: "u1", issueId: "i1", subject: "Renamed" });
    // supplied satellites routed to their setters
    expect(seen.setIssueLabels).toEqual({ actorId: "u1", issueId: "i1", labelIds: ["l1", "l2"] });
    expect(seen.setIssueMilestone).toEqual({ actorId: "u1", issueId: "i1", milestoneId: "m1" });
    // an omitted satellite (assignees) must NOT be touched
    expect(seen.setIssueAssignees).toBeUndefined();
    // result is the re-hydrated detail
    expect(seen.getIssueDetail).toEqual({ actorId: "u1", issueId: "i1" });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ id: "i1", labels: [] });
  });
});

describe("issue_update against a database", () => {
  async function setup() {
    const { createTestDb } = await import("../impl/test-db.js");
    const { createSqlBehaviors } = await import("../impl/index.js");
    const { ensureBootstrapped } = await import("../impl/bootstrap.js");
    const db = await createTestDb();
    const b = createSqlBehaviors(db);
    const s = (await ensureBootstrapped(b))!;
    const A = s.adminId;
    const issue = await b.createIssue({ actorId: A, projectId: s.projectId, issueTypeId: s.issueTypeId, priorityId: s.priorityId, subject: "x" });
    const client = await connect(b, { actorId: A });
    const update = async (args: Record<string, unknown>) => {
      const r = await client.callTool({ name: "issue_update", arguments: { issueId: issue.id, ...args } });
      expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
    };
    const detail = () => b.getIssueDetail({ actorId: A, issueId: issue.id });
    return { db, b, s, A, issue, update, detail };
  }

  it("changes the date it is given and keeps the other, and takes a date away when told null", async () => {
    const { db, update, detail } = await setup();
    await update({ startDate: "2026-12-01", dueDate: "2026-12-20" });
    await update({ dueDate: "2027-01-10" });
    expect((await detail()).schedule).toMatchObject({ startDate: "2026-12-01", dueDate: "2027-01-10" });
    await update({ startDate: null });
    const { schedule } = await detail();
    expect(schedule?.startDate).toBeUndefined();
    expect(schedule?.dueDate).toBe("2027-01-10");
    await db.destroy();
  });

  it("takes a milestone, a parent, a category and an iteration off when told null", async () => {
    const { db, b, s, A, update, detail } = await setup();
    const milestone = await b.createMilestone({ actorId: A, projectId: s.projectId, name: "m" });
    const iteration = await b.createIteration({ actorId: A, projectId: s.projectId, name: "it", startDate: "2026-12-01", endDate: "2026-12-14" });
    const category = await b.createCategory({ actorId: A, projectId: s.projectId, name: "c" });
    const parent = await b.createIssue({ actorId: A, projectId: s.projectId, issueTypeId: s.issueTypeId, priorityId: s.priorityId, subject: "parent" });
    await update({ milestoneId: milestone.id, iterationId: iteration.id, categoryId: category.id, parentIssueId: parent.id, description: "d" });
    expect(await detail()).toMatchObject({ milestone: { id: milestone.id }, iteration: { id: iteration.id }, category: { id: category.id }, parent: { id: parent.id }, description: "d" });
    await update({ milestoneId: null, iterationId: null, categoryId: null, parentIssueId: null, description: null });
    const after = await detail();
    for (const k of ["milestone", "iteration", "category", "parent", "description"] as const) expect(after[k], k).toBeUndefined();
    await db.destroy();
  });
});
