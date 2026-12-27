import {
  IssueAssignee,
  IssueLabel,
  IssueCategory,
  IssueMilestone,
  IssueParent,
  IssueSchedule,
  IssueEstimation,
  IssueProgress,
  IssueIteration,
  IssueWatcher,
  IssueRelation,
} from "../../schema/index.js";
import type { Behaviors } from "../../mcp/behaviors.js";
import type { Ctx } from "../ctx.js";
import { NotFoundError } from "../errors.js";
import { makeCodec } from "../db/codec.js";
import { appendActivity } from "../timeline.js";
import { recordScheduleChange, recordEstimationChange } from "../issue-events.js";
import { notifyIssueEvent } from "../notifications.js";
import { assertAssignable, assertWritable, scopeAllowsProject } from "../permissions.js";
import { asMissing, assertCanReadIssue, assertCanWriteIssue, issueVisible } from "../issue-visibility.js";
import { listPage } from "../listing.js";
import { assertInProject, assertNoCycle } from "../references.js";
import { inTransaction } from "../tx.js";
import { assertNoLoop, isSuccession, orderOf, pushFollowers } from "../succession.js";

type SatelliteMethods =
  | "setIssueAssignees" | "setIssueLabels" | "setIssueCategory" | "setIssueMilestone"
  | "setIssueParent" | "setIssueSchedule" | "setIssueEstimation" | "setIssueProgress" | "setIssueIteration"
  | "watchIssue" | "unwatchIssue" | "listIssueWatchers"
  | "createIssueRelation" | "deleteIssueRelation" | "listIssueRelations";

export function issueSatelliteBehaviors(ctx: Ctx): Pick<Behaviors, SatelliteMethods> {
  const db = ctx.db;
  const adb = db as unknown as import("kysely").Kysely<any>;
  const assigneeCodec = makeCodec(IssueAssignee);
  const labelCodec = makeCodec(IssueLabel);
  const categoryCodec = makeCodec(IssueCategory);
  const milestoneCodec = makeCodec(IssueMilestone);
  const parentCodec = makeCodec(IssueParent);
  const scheduleCodec = makeCodec(IssueSchedule);
  const estimationCodec = makeCodec(IssueEstimation);
  const progressCodec = makeCodec(IssueProgress);
  const iterationCodec = makeCodec(IssueIteration);
  const watcherCodec = makeCodec(IssueWatcher);
  const relationCodec = makeCodec(IssueRelation);

  /** Replace the single 0..1 satellite row for an issue and return the new value. */
  /** Make `value` the issue's only row in `table`; null leaves it none. */
  const upsertOne = async <T, V extends T | null>(
    table: string,
    codec: { encode: (v: T) => Record<string, unknown> },
    issueId: string,
    value: V,
  ): Promise<V> => {
    await inTransaction(adb, async (trx: any) => {
      await trx.deleteFrom(table).where("issue_id", "=", issueId).execute();
      if (value !== null) await trx.insertInto(table).values(codec.encode(value as T)).execute();
    });
    return value;
  };

  /** A mirrored project takes no watchers: nothing there is announced. */
  const assertIssueWritable = async (issueId: string): Promise<void> => {
    const row = await db.selectFrom("issues").select("project_id").where("id", "=", issueId).executeTakeFirst();
    if (row) await assertWritable(ctx, row.project_id);
  };

  return {
    setIssueAssignees: async ({ actorId, issueId, assigneeIds }) => {
      const projectId = await assertCanWriteIssue(ctx, issueId, actorId, "issue.assign");
      await assertAssignable(ctx, projectId, assigneeIds);
      const assignees = assigneeIds.map((assigneeId) => IssueAssignee.parse({ id: ctx.genId(), issueId, assigneeId }));
      await inTransaction(db, async (trx) => {
        await trx.deleteFrom("issue_assignees").where("issue_id", "=", issueId).execute();
        if (assignees.length) await trx.insertInto("issue_assignees").values(assignees.map((a) => assigneeCodec.encode(a)) as never).execute();
        await appendActivity(ctx, trx, { projectId, userId: actorId, action: "assigned", targetType: "issue", targetId: issueId });
        await notifyIssueEvent(ctx, trx as never, { projectId, issueId, authorId: actorId, eventType: "issue.assigned", title: "You were assigned", actorId, onlyRecipients: assigneeIds });
      });
      return { assignees };
    },

    setIssueLabels: async ({ actorId, issueId, labelIds }) => {
      const projectId = await assertCanWriteIssue(ctx, issueId, actorId, "issue.update");
      await assertInProject(db, projectId, "labels", labelIds);
      const labels = labelIds.map((labelId) => IssueLabel.parse({ id: ctx.genId(), issueId, labelId }));
      await inTransaction(db, async (trx) => {
        await trx.deleteFrom("issue_labels").where("issue_id", "=", issueId).execute();
        if (labels.length) await trx.insertInto("issue_labels").values(labels.map((l) => labelCodec.encode(l)) as never).execute();
        await appendActivity(ctx, trx, { projectId, userId: actorId, action: "labeled", targetType: "issue", targetId: issueId });
      });
      return { labels };
    },

    setIssueCategory: async ({ actorId, issueId, categoryId }) => {
      const projectId = await assertCanWriteIssue(ctx, issueId, actorId, "issue.update");
      if (categoryId === null) return upsertOne("issue_categories", categoryCodec, issueId, null);
      await assertInProject(db, projectId, "categories", [categoryId]);
      return upsertOne("issue_categories", categoryCodec, issueId, IssueCategory.parse({ id: ctx.genId(), issueId, categoryId }));
    },

    setIssueMilestone: async ({ actorId, issueId, milestoneId }) => {
      const projectId = await assertCanWriteIssue(ctx, issueId, actorId, "issue.update");
      if (milestoneId === null) return upsertOne("issue_milestones", milestoneCodec, issueId, null);
      await assertInProject(db, projectId, "milestones", [milestoneId]);
      return upsertOne("issue_milestones", milestoneCodec, issueId, IssueMilestone.parse({ id: ctx.genId(), issueId, milestoneId }));
    },

    setIssueParent: async ({ actorId, childIssueId, parentIssueId }) => {
      await assertCanWriteIssue(ctx, childIssueId, actorId, "issue.update");
      if (parentIssueId === null) {
        await db.deleteFrom("issue_parents").where("child_issue_id", "=", childIssueId).execute();
        return null;
      }
      // The parent must be an issue the actor can actually see — no linking to a
      // private issue in a project they have no access to.
      await assertCanReadIssue(ctx, parentIssueId, actorId);
      const value = IssueParent.parse({ id: ctx.genId(), childIssueId, parentIssueId });
      await inTransaction(adb, async (trx: any) => {
        await trx.deleteFrom("issue_parents").where("child_issue_id", "=", childIssueId).execute();
        await assertNoCycle(trx, { table: "issue_parents", child: "child_issue_id", parent: "parent_issue_id" }, childIssueId, parentIssueId);
        await trx.insertInto("issue_parents").values(parentCodec.encode(value)).execute();
      });
      return value;
    },

    setIssueSchedule: async ({ actorId, issueId, startDate, dueDate }) => {
      const projectId = await assertCanWriteIssue(ctx, issueId, actorId, "issue.update");
      const value = IssueSchedule.parse({ id: ctx.genId(), issueId, startDate, dueDate });
      await inTransaction(db, async (trx) => {
        const old = await trx.selectFrom("issue_schedules").select(["start_date", "due_date"]).where("issue_id", "=", issueId).executeTakeFirst();
        await trx.deleteFrom("issue_schedules").where("issue_id", "=", issueId).execute();
        await trx.insertInto("issue_schedules").values(scheduleCodec.encode(value) as never).execute();
        await recordScheduleChange(ctx, trx, { issueId, projectId, userId: actorId, from: { startDate: old?.start_date, dueDate: old?.due_date }, to: { startDate, dueDate } });
        await pushFollowers(ctx, trx, issueId, actorId);
      });
      return value;
    },

    setIssueEstimation: async ({ actorId, issueId, estimatedHours }) => {
      const projectId = await assertCanWriteIssue(ctx, issueId, actorId, "issue.update");
      const value = IssueEstimation.parse({ id: ctx.genId(), issueId, estimatedHours });
      await inTransaction(db, async (trx) => {
        const old = await trx.selectFrom("issue_estimations").select("estimated_hours").where("issue_id", "=", issueId).executeTakeFirst();
        await trx.deleteFrom("issue_estimations").where("issue_id", "=", issueId).execute();
        await trx.insertInto("issue_estimations").values(estimationCodec.encode(value) as never).execute();
        await recordEstimationChange(ctx, trx, { issueId, projectId, userId: actorId, fromHours: old?.estimated_hours ?? null, toHours: estimatedHours });
      });
      return value;
    },

    setIssueProgress: async ({ actorId, issueId, doneRatio }) => {
      await assertCanWriteIssue(ctx, issueId, actorId, "issue.update");
      return upsertOne("issue_progress", progressCodec, issueId, IssueProgress.parse({ id: ctx.genId(), issueId, doneRatio }));
    },

    setIssueIteration: async ({ actorId, issueId, iterationId }) => {
      const projectId = await assertCanWriteIssue(ctx, issueId, actorId, "issue.update");
      if (iterationId === null) return upsertOne("issue_iterations", iterationCodec, issueId, null);
      await assertInProject(db, projectId, "iterations", [iterationId]);
      return upsertOne("issue_iterations", iterationCodec, issueId, IssueIteration.parse({ id: ctx.genId(), issueId, iterationId }));
    },

    watchIssue: async ({ actorId, issueId }) => {
      // You may only subscribe to an issue you can actually see — otherwise a
      // watch is both an unauthorized write and a foothold on its notifications.
      await assertCanReadIssue(ctx, issueId, actorId);
      await assertIssueWritable(issueId);
      const existing = await db.selectFrom("issue_watchers").selectAll().where("issue_id", "=", issueId).where("user_id", "=", actorId).executeTakeFirst();
      if (existing) return watcherCodec.decode(existing);
      const w = IssueWatcher.parse({ id: ctx.genId(), issueId, userId: actorId });
      await db.insertInto("issue_watchers").values(watcherCodec.encode(w) as never).execute();
      return w;
    },

    unwatchIssue: async ({ actorId, issueId }) => {
      await assertWritable(ctx);
      // Taking oneself off needs no right to read the issue any more, but a key stays inside its projects.
      const issue = await db.selectFrom("issues").select("project_id").where("id", "=", issueId).executeTakeFirst();
      if (issue && !scopeAllowsProject(ctx, issue.project_id)) return;
      await db.deleteFrom("issue_watchers").where("issue_id", "=", issueId).where("user_id", "=", actorId).execute();
    },

    listIssueWatchers: async ({ actorId, issueId }) => {
      await assertCanReadIssue(ctx, issueId, actorId);
      const rows = await db.selectFrom("issue_watchers").selectAll().where("issue_id", "=", issueId).orderBy("id").execute();
      return { watchers: rows.map((r) => watcherCodec.decode(r)) };
    },

    createIssueRelation: async ({ actorId, issueId, relatedIssueId, relationType, delay }) => {
      await assertCanWriteIssue(ctx, issueId, actorId, "issue.update");
      // The related issue must be visible to the actor — no relating to a private
      // issue they can't see.
      await assertCanReadIssue(ctx, relatedIssueId, actorId);
      const relation = IssueRelation.parse({ id: ctx.genId(), issueId, relatedIssueId, relationType, delay });
      const order = isSuccession(relationType) ? orderOf(relation) : undefined;
      // Putting an issue after another moves its dates, then and later: that takes being able to change it.
      if (order && order.then !== issueId) await assertCanWriteIssue(ctx, order.then, actorId, "issue.update");
      await inTransaction(db, async (trx) => {
        if (order) await assertNoLoop(trx, order.first, order.then);
        await trx.insertInto("issue_relations").values(relationCodec.encode(relation) as never).execute();
        // What comes after starts after what comes first, from now on.
        if (order) await pushFollowers(ctx, trx, order.first, actorId);
      });
      return relation;
    },

    deleteIssueRelation: async ({ actorId, relationId }) => {
      const row = await db.selectFrom("issue_relations").select("issue_id").where("id", "=", relationId).executeTakeFirst();
      if (!row) throw new NotFoundError("IssueRelation", relationId);
      await asMissing("IssueRelation", relationId, () => assertCanWriteIssue(ctx, row.issue_id, actorId, "issue.update"));
      await db.deleteFrom("issue_relations").where("id", "=", relationId).execute();
    },

    listIssueRelations: async ({ actorId, issueId, relationType, pagination }) => {
      await assertCanReadIssue(ctx, issueId, actorId);
      let q = db.selectFrom("issue_relations").selectAll().where("issue_id", "=", issueId);
      if (relationType) q = q.where("relation_type", "=", relationType);
      // Don't reveal links to issues the actor can't read.
      const visible = await issueVisible(ctx, actorId);
      q = q.where("related_issue_id", "in", (eb) => eb.selectFrom("issues").select("id").where(visible));
      const page = await listPage(q, { name: "relations", keys: [] }, "id", pagination);
      return { items: page.items.map((r) => relationCodec.decode(r)), nextCursor: page.nextCursor };
    },
  };
}
