import { describe, expect, it } from "vitest";
import { createTestDb } from "./test-db.js";
import { createSqlBehaviors } from "./index.js";
import { ensureBootstrapped } from "./bootstrap.js";

async function setup() {
  const db = await createTestDb();
  const b = createSqlBehaviors(db);
  const s = (await ensureBootstrapped(b))!;
  return { db, b, s, A: s.adminId, P: s.projectId };
}

describe("every update", () => {
  it("takes away what it is told null, as stored and as read back", async () => {
    const { db, b, s, A, P } = await setup();
    const status = await b.updateStatus({ actorId: A, statusId: s.statusIds.todo, color: "#123456", description: "d" });
    expect(status).toMatchObject({ color: "#123456", description: "d" });
    await b.updateStatus({ actorId: A, statusId: s.statusIds.todo, color: null, description: null });
    expect(await b.getStatus({ actorId: A, statusId: s.statusIds.todo })).not.toHaveProperty("color");

    const template = await b.createIssueTemplate({ actorId: A, projectId: P, name: "t", descriptionTemplate: "x", issueTypeId: s.issueTypeId, defaultLabelIds: [] });
    await b.updateIssueTemplate({ actorId: A, templateId: template.id, issueTypeId: null, titlePrefix: "[x]" });
    expect(await b.getIssueTemplate({ actorId: A, templateId: template.id })).toMatchObject({ titlePrefix: "[x]" });
    expect(await b.getIssueTemplate({ actorId: A, templateId: template.id })).not.toHaveProperty("issueTypeId");

    const view = await b.createProjectView({ actorId: A, projectId: P, ownerId: A, name: "v", filter: {}, groupBy: "status", visibility: "private" });
    await b.updateProjectView({ actorId: A, viewId: view.id, groupBy: null });
    expect(await b.getProjectView({ actorId: A, viewId: view.id })).not.toHaveProperty("groupBy");

    await b.updateProject({ actorId: A, projectId: P, description: "about", codeOfConduct: "be kind" });
    await b.updateProject({ actorId: A, projectId: P, description: null, codeOfConduct: null });
    const project = await b.getProject({ actorId: A, projectId: P });
    expect(project).not.toHaveProperty("description");
    expect(project).not.toHaveProperty("codeOfConduct");
    expect(project).not.toHaveProperty("codeOfConductUpdatedAt");

    const milestone = await b.createMilestone({ actorId: A, projectId: P, name: "m", description: "d" });
    await b.closeMilestone({ actorId: A, milestoneId: milestone.id, releaseDate: "2026-12-01" });
    expect(await b.reopenMilestone({ actorId: A, milestoneId: milestone.id })).not.toHaveProperty("releaseDate");
    expect(await b.getMilestone({ actorId: A, milestoneId: milestone.id })).not.toHaveProperty("releaseDate");
    await db.destroy();
  });

  it("writes only what it changes, so it does not undo a change to something else", async () => {
    const { db, b, s, A, P } = await setup();
    const issue = await b.createIssue({ actorId: A, projectId: P, issueTypeId: s.issueTypeId, priorityId: s.priorityId, subject: "x" });
    const stale = await b.getIssue({ actorId: A, issueId: issue.id });
    await b.updateIssue({ actorId: A, issueId: issue.id, description: "by someone else" });
    // A second writer still holding `stale` changes the subject only.
    await b.updateIssue({ actorId: A, issueId: stale.id, subject: "renamed" });
    expect(await b.getIssue({ actorId: A, issueId: issue.id })).toMatchObject({ subject: "renamed", description: "by someone else" });
    await db.destroy();
  });
});

describe("a moved issue", () => {
  it("takes the time spent on it along, so its new key is not read in the project it left", async () => {
    const { db, b, s, A, P } = await setup();
    const issue = await b.createIssue({ actorId: A, projectId: P, issueTypeId: s.issueTypeId, priorityId: s.priorityId, subject: "x" });
    const entry = await b.createTimeEntry({ actorId: A, projectId: P, issueId: issue.id, userId: A, activityId: "dev", hours: 1, spentOn: "2026-03-01" });
    const dest = await b.createProject({ actorId: A, identifier: "dest", name: "Dest" });
    await b.moveIssue({ actorId: A, issueId: issue.id, targetProjectId: dest.id });
    expect(await b.getTimeEntry({ actorId: A, timeEntryId: entry.id })).toMatchObject({ projectId: dest.id });
    expect((await b.listTimeEntries({ actorId: A, projectId: P, pagination: { limit: 10 } })).items).toEqual([]);
    await db.destroy();
  });
});
