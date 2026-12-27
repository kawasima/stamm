import { describe, expect, it } from "vitest";
import { MirrorReadOnlyError, NotFoundError } from "../errors.js";
import { createSqlBehaviors } from "../index.js";
import type { Behaviors } from "../../mcp/behaviors.js";
import { world } from "../test-world.js";
import { SIMPLE_TOOLS } from "../../mcp/catalog.js";
import { CREATE, DELETE, GET, LIST, UPDATE } from "../../mcp/admin.js";

const page = { pagination: { limit: 100 } };
const SOURCE = "https://tracker.example/acme/widgets";

/** The world, with its public project turned into a mirror after it was filled. */
async function mirrored() {
  const w = await world();
  const fresh = await w.b.createProject({ actorId: w.A, identifier: "native", name: "Native" });
  const role = (await w.b.listRoles({ actorId: w.A, ...page })).items[0]!;
  await w.b.addProjectMember({ actorId: w.A, projectId: fresh.id, userId: w.insider.id, roleIds: [role.id] });
  const native = await w.b.createIssue({ actorId: w.A, projectId: fresh.id, issueTypeId: w.s.issueTypeId, priorityId: w.s.priorityId, statusId: w.s.statusIds.todo, subject: "native" });
  const relation = (await w.b.listIssueRelations({ actorId: w.A, issueId: w.shown.id, ...page })).items[0]!;
  await w.db.insertInto("project_mirrors").values({ id: "mirror", project_id: w.pub, system: "github", source_url: SOURCE, sync_user_id: w.A }).execute();
  return { ...w, fresh, native, relation, role };
}
type M = Awaited<ReturnType<typeof mirrored>>;

/** Every write that lands in a project, aimed at the mirrored one. */
function writes(m: M, b: Behaviors, actorId: string): Record<string, () => Promise<unknown>> {
  const { s, pub, ids } = m;
  const issueId = m.shown.id;
  const first = (k: string) => ids[k]![0]!;
  return {
    createIssue: () => b.createIssue({ actorId, projectId: pub, issueTypeId: s.issueTypeId, priorityId: s.priorityId, subject: "x" }),
    updateIssue: () => b.updateIssue({ actorId, issueId, subject: "x" }),
    deleteIssue: () => b.deleteIssue({ actorId, issueId }),
    "moveIssue out": () => b.moveIssue({ actorId, issueId, targetProjectId: m.fresh.id }),
    "moveIssue in": () => b.moveIssue({ actorId, issueId: m.native.id, targetProjectId: pub }),
    transitionIssueStatus: () => b.transitionIssueStatus({ actorId, issueId, toStatusId: s.statusIds.done }),
    watchIssue: () => b.watchIssue({ actorId, issueId }),
    setIssueAssignees: () => b.setIssueAssignees({ actorId, issueId, assigneeIds: [] }),
    setIssueLabels: () => b.setIssueLabels({ actorId, issueId, labelIds: [] }),
    setIssueCategory: () => b.setIssueCategory({ actorId, issueId, categoryId: first("categoryId") }),
    setIssueMilestone: () => b.setIssueMilestone({ actorId, issueId, milestoneId: first("milestoneId") }),
    setIssueParent: () => b.setIssueParent({ actorId, childIssueId: issueId, parentIssueId: m.ofLimited.id }),
    "setIssueMilestone off": () => b.setIssueMilestone({ actorId, issueId, milestoneId: null }),
    "setIssueParent off": () => b.setIssueParent({ actorId, childIssueId: issueId, parentIssueId: null }),
    "setIssueCategory off": () => b.setIssueCategory({ actorId, issueId, categoryId: null }),
    "setIssueIteration off": () => b.setIssueIteration({ actorId, issueId, iterationId: null }),
    setIssueSchedule: () => b.setIssueSchedule({ actorId, issueId, dueDate: "2026-05-01" }),
    setIssueEstimation: () => b.setIssueEstimation({ actorId, issueId, estimatedHours: 1 }),
    setIssueProgress: () => b.setIssueProgress({ actorId, issueId, doneRatio: 10 }),
    setIssueIteration: () => b.setIssueIteration({ actorId, issueId, iterationId: first("iterationId") }),
    createIssueRelation: () => b.createIssueRelation({ actorId, issueId, relatedIssueId: m.native.id, relationType: "relates_to" }),
    deleteIssueRelation: () => b.deleteIssueRelation({ actorId, relationId: m.relation.id }),
    createComment: () => b.createComment({ actorId, issueId, body: "x" }),
    updateComment: () => b.updateComment({ actorId, commentId: first("commentId"), body: "x" }),
    deleteComment: () => b.deleteComment({ actorId, commentId: first("commentId") }),
    createAttachment: () => b.createAttachment({ actorId, targetType: "issue", targetId: issueId, filename: "a.txt", contentType: "text/plain", sizeBytes: 1, storageKey: "k" }),
    deleteAttachment: () => b.deleteAttachment({ actorId, attachmentId: first("attachmentId") }),
    createMilestone: () => b.createMilestone({ actorId, projectId: pub, name: "x" }),
    updateMilestone: () => b.updateMilestone({ actorId, milestoneId: first("milestoneId"), name: "x" }),
    deleteMilestone: () => b.deleteMilestone({ actorId, milestoneId: first("milestoneId") }),
    closeMilestone: () => b.closeMilestone({ actorId, milestoneId: first("milestoneId") }),
    reopenMilestone: () => b.reopenMilestone({ actorId, milestoneId: first("milestoneId") }),
    lockMilestone: () => b.lockMilestone({ actorId, milestoneId: first("milestoneId") }),
    createIteration: () => b.createIteration({ actorId, projectId: pub, name: "x", startDate: "2026-02-01", endDate: "2026-02-14" }),
    updateIteration: () => b.updateIteration({ actorId, iterationId: first("iterationId"), name: "x" }),
    deleteIteration: () => b.deleteIteration({ actorId, iterationId: first("iterationId") }),
    createTimeEntry: () => b.createTimeEntry({ actorId, projectId: pub, userId: actorId, activityId: "dev", hours: 1, spentOn: "2026-03-01" }),
    updateTimeEntry: () => b.updateTimeEntry({ actorId, timeEntryId: first("timeEntryId"), hours: 2 }),
    deleteTimeEntry: () => b.deleteTimeEntry({ actorId, timeEntryId: first("timeEntryId") }),
    createDraftIssue: () => b.createDraftIssue({ actorId, projectId: pub, title: "x" }),
    updateDraftIssue: () => b.updateDraftIssue({ actorId, draftId: first("draftId"), title: "x" }),
    deleteDraftIssue: () => b.deleteDraftIssue({ actorId, draftId: first("draftId") }),
    convertDraftToIssue: () => b.convertDraftToIssue({ actorId, draftId: first("draftId"), issueTypeId: s.issueTypeId, priorityId: s.priorityId }),
    createIssueTemplate: () => b.createIssueTemplate({ actorId, projectId: pub, name: "x", descriptionTemplate: "x" }),
    updateIssueTemplate: () => b.updateIssueTemplate({ actorId, templateId: first("templateId"), name: "x" }),
    deleteIssueTemplate: () => b.deleteIssueTemplate({ actorId, templateId: first("templateId") }),
  };
}

/** The ones only an admin may make anywhere. */
function adminWrites(m: M, b: Behaviors, actorId: string): Record<string, () => Promise<unknown>> {
  const { s, pub, ids } = m;
  const first = (k: string) => ids[k]![0]!;
  return {
    setWorkflowTransitions: () => b.setWorkflowTransitions({ actorId, projectId: pub, issueTypeId: s.issueTypeId, transitions: [] }),
    setDefaultStatus: () => b.setDefaultStatus({ actorId, projectId: pub, issueTypeId: s.issueTypeId, statusId: s.statusIds.done }),
    createLabel: () => b.createLabel({ actorId, projectId: pub, name: "x", color: "#111111" }),
    updateLabel: () => b.updateLabel({ actorId, labelId: first("labelId"), name: "y" }),
    deleteLabel: () => b.deleteLabel({ actorId, labelId: first("labelId") }),
    createCategory: () => b.createCategory({ actorId, projectId: pub, name: "x" }),
    updateCategory: () => b.updateCategory({ actorId, categoryId: first("categoryId"), name: "y" }),
    deleteCategory: () => b.deleteCategory({ actorId, categoryId: first("categoryId") }),
  };
}

/** Writes that stay open in a mirrored project, or are not about a project at all. */
const NOT_REFUSED: Record<string, string> = {
  updateProject: "the project's own settings", archiveProject: "the project's own settings", unarchiveProject: "the project's own settings",
  setProjectVisibility: "who may read", setProjectParent: "where it sits", deleteProject: "removes the copy",
  addProjectMember: "who may read", updateProjectMember: "who may read", removeProjectMember: "who may read",
  createProjectView: "the reader's own", updateProjectView: "the reader's own", deleteProjectView: "the reader's own", moveIssueOnBoard: "the reader's own",
  unwatchIssue: "takes the reader off", instantiateTemplate: "writes nothing",
  createProject: "no project yet",
  createStatus: "workspace", updateStatus: "workspace", deleteStatus: "workspace",
  createPriority: "workspace", updatePriority: "workspace", deletePriority: "workspace",
  createIssueType: "workspace", updateIssueType: "workspace", deleteIssueType: "workspace",
  createRole: "workspace", updateRole: "workspace", deleteRole: "workspace",
  createUser: "workspace", updateUser: "workspace", deleteUser: "workspace",
  createUserGroup: "workspace", updateUserGroup: "workspace", deleteUserGroup: "workspace",
  createCustomFieldDefinition: "workspace", updateCustomFieldDefinition: "workspace", deleteCustomFieldDefinition: "workspace",
  setUserStatus: "the user's own", addGroupMember: "workspace", removeGroupMember: "workspace",
  issueUserKey: "the user's own", revokeUserKey: "the user's own",
  markNotificationRead: "the reader's own", markAllNotificationsRead: "the reader's own",
  createProjectMirror: "the sync's own", putExternalIssue: "the sync's own", putExternalComment: "the sync's own",
  putExternalUser: "the sync's own", putExternalRef: "the sync's own", recordSyncRun: "the sync's own",
};
/** Behaviors told apart as reads by their name; what the tools declare holds the name to it. */
const READS = /^(get|list)/;
const isRead = (behavior: string): boolean => READS.test(behavior) || NOT_REFUSED[behavior] === "writes nothing";

describe("a mirrored project", () => {
  it("tells a read from a write the way the tools declare it", () => {
    for (const t of SIMPLE_TOOLS) expect(isRead(t.behavior), t.name).toBe(!!t.annotations?.readOnlyHint);
    for (const e of [GET, LIST].flatMap((m) => Object.values(m))) expect(isRead(e.behavior), e.behavior).toBe(true);
    for (const e of [CREATE, UPDATE, DELETE].flatMap((m) => Object.values(m))) expect(isRead(e.behavior), e.behavior).toBe(false);
  });

  it("has every write accounted for: refused here, or left open for a reason", async () => {
    const m = await mirrored();
    const covered = new Set([...Object.keys(writes(m, m.b, m.A)), ...Object.keys(adminWrites(m, m.b, m.A))].map((k) => k.split(" ")[0]!));
    const all = Object.keys(m.b).filter((k) => k !== "atomically" && !READS.test(k));
    expect(all.filter((k) => !covered.has(k) && !(k in NOT_REFUSED)).sort()).toEqual([]);
    await m.db.destroy();
  });

  it("refuses every write to an issue and what hangs off it, from an admin too", async () => {
    const m = await mirrored();
    for (const [name, write] of Object.entries({ ...writes(m, m.b, m.A), ...adminWrites(m, m.b, m.A) })) {
      const err = await write().then(() => undefined, (e: unknown) => e);
      expect(err, name).toBeInstanceOf(MirrorReadOnlyError);
      expect((err as Error).message, name).toBe(`Project ${(await m.b.getProject({ actorId: m.A, projectId: m.pub })).identifier} mirrors ${SOURCE}; change it there`);
    }
    await m.db.destroy();
  });

  it("tells a member who holds every permission, and a reader who holds none, that it is a copy", async () => {
    const m = await mirrored();
    for (const who of [m.insider.id, m.outsider.id]) {
      for (const [name, write] of Object.entries({ ...writes(m, m.b, who), ...adminWrites(m, m.b, who) })) {
        if (name === "moveIssue in" && who === m.outsider.id) continue; // the issue it would bring in is one they cannot see
        await expect(write(), `${name} by ${who}`).rejects.toBeInstanceOf(MirrorReadOnlyError);
      }
    }
    await m.db.destroy();
  });

  it("is changed by none of the refused writes", async () => {
    const m = await mirrored();
    const snapshot = async () => JSON.stringify(await Promise.all(
      ["issues", "comments", "labels", "milestones", "issue_watchers", "issue_labels", "issue_status_changes", "time_entries", "draft_issues", "attachments", "issue_relations"]
        .map((t) => (m.db as unknown as import("kysely").Kysely<any>).selectFrom(t).selectAll().orderBy("id").execute())));
    const before = await snapshot();
    for (const write of Object.values({ ...writes(m, m.b, m.A), ...adminWrites(m, m.b, m.A) })) await write().catch(() => undefined);
    expect((await snapshot()) === before).toBe(true);
    await m.db.destroy();
  });

  it("lets the sync write, and nobody who merely is the sync user", async () => {
    const m = await mirrored();
    const sync = createSqlBehaviors(m.db, { sync: true });
    const made = await sync.createIssue({ actorId: m.A, projectId: m.pub, issueTypeId: m.s.issueTypeId, priorityId: m.s.priorityId, subject: "from over there" });
    await sync.createComment({ actorId: m.A, issueId: made.id, body: "copied" });
    await sync.createLabel({ actorId: m.A, projectId: m.pub, name: "copied", color: "#222222" });
    // The mirror names the admin as its sync user; through an ordinary caller that changes nothing.
    await expect(m.b.createComment({ actorId: m.A, issueId: made.id, body: "by hand" })).rejects.toBeInstanceOf(MirrorReadOnlyError);
    await m.db.destroy();
  });

  it("tells someone who cannot see it nothing but that it is missing", async () => {
    const m = await mirrored();
    await m.db.insertInto("project_mirrors").values({ id: "hidden-mirror", project_id: m.priv, system: "github", source_url: "https://tracker.example/acme/secret", sync_user_id: m.A }).execute();
    const err = await m.b.createIssue({ actorId: m.outsider.id, projectId: m.priv, issueTypeId: m.s.issueTypeId, priorityId: m.s.priorityId, subject: "x" }).then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundError);
    expect((err as Error).message).not.toContain("secret");
    await m.db.destroy();
  });

  it("still takes members, visibility, and each reader's own views", async () => {
    const m = await mirrored();
    await m.b.addProjectMember({ actorId: m.A, projectId: m.pub, userId: m.outsider.id, roleIds: [m.role.id] });
    await m.b.setProjectVisibility({ actorId: m.A, projectId: m.pub, visibility: "private" });
    const view = await m.b.createProjectView({ actorId: m.insider.id, projectId: m.pub, ownerId: m.insider.id, name: "mine", filter: {}, visibility: "private" });
    await m.b.moveIssueOnBoard({ actorId: m.insider.id, viewId: view.id, issueId: m.shown.id, position: 3 });
    await m.b.deleteProjectView({ actorId: m.insider.id, viewId: view.id });
    await m.b.unwatchIssue({ actorId: m.insider.id, issueId: m.shown.id });
    await m.db.destroy();
  });

  it("leaves other projects as they were", async () => {
    const m = await mirrored();
    await m.b.updateIssue({ actorId: m.insider.id, issueId: m.native.id, subject: "still mine to change" });
    await m.b.createIssueRelation({ actorId: m.insider.id, issueId: m.native.id, relatedIssueId: m.shown.id, relationType: "relates_to" });
    await m.db.destroy();
  });
});
