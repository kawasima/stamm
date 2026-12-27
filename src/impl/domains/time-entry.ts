import { sql } from "kysely";
import { TimeEntry } from "../../schema/index.js";
import type { TimeEntry as TimeEntryT } from "../../schema/index.js";
import type { Behaviors } from "../../mcp/behaviors.js";
import type { Ctx } from "../ctx.js";
import { patch, updatable } from "../patch.js";
import * as B from "../../behavior/index.js";
import { NotFoundError } from "../errors.js";
import { assertInProject } from "../references.js";
import { makeCodec } from "../db/codec.js";
import { assertAssignable, assertCanWrite, assertCanReadProject, assertOwnOrAdmin, isGlobalAdmin } from "../permissions.js";
import { asMissing, assertCanReadIssue, issueEventsVisible } from "../issue-visibility.js";
import { listPage } from "../listing.js";

type TimeMethods = "createTimeEntry" | "getTimeEntry" | "updateTimeEntry" | "deleteTimeEntry" | "listTimeEntries" | "getTimeSummary";

export function timeEntryBehaviors(ctx: Ctx): Pick<Behaviors, TimeMethods> {
  const db = ctx.db;
  const codec = makeCodec(TimeEntry);

  /**
   * SQL condition on a row of `time_entries`: may `actorId` read it? Their own; and in
   * a project they can read, what is logged on no issue or on one whose Events they
   * can read (an entry is an Event, and outlives its issue).
   */
  const entryVisible = async (actorId: string) => {
    const ids = ctx.scope?.projectIds;
    const inScope = ids === undefined ? sql<boolean>`1 = 1` : ids.length > 0 ? sql<boolean>`time_entries.project_id in (${sql.join(ids)})` : sql<boolean>`1 = 0`;
    if (await isGlobalAdmin(ctx, actorId)) return inScope;
    const issue = sql.ref("time_entries.issue_id");
    return sql<boolean>`(${inScope} and (time_entries.user_id = ${actorId} or (
      (exists(select 1 from project_memberships m where m.project_id = time_entries.project_id and m.user_id = ${actorId})
        or exists(select 1 from project_categories c where c.project_id = time_entries.project_id and c.visibility = 'public'))
      and (${issue} is null or ${await issueEventsVisible(ctx, actorId, issue)}))))`;
  };

  const loadFor = async (id: string, actorId: string): Promise<TimeEntryT> => {
    const row = await db.selectFrom("time_entries").selectAll().where("id", "=", id).where(await entryVisible(actorId)).executeTakeFirst();
    if (!row) throw new NotFoundError("TimeEntry", id);
    return codec.decode(row);
  };

  return {
    createTimeEntry: async (args) => {
      await assertCanWrite(ctx, args.projectId, args.actorId, "time_entry.create");
      // Time in someone else's name is theirs: an admin may log it, for a member only,
      // since the entry tells whoever it names about the project.
      if (args.userId !== args.actorId) {
        await assertOwnOrAdmin(ctx, args.actorId, args.userId, "time");
        await assertAssignable(ctx, args.projectId, [args.userId]);
      }
      if (args.issueId) await assertCanReadIssue(ctx, args.issueId, args.actorId);
      await assertInProject(db, args.projectId, "issues", [args.issueId]);
      const entry = TimeEntry.parse({
        id: ctx.genId(), occurredAt: ctx.now(), projectId: args.projectId, issueId: args.issueId,
        userId: args.userId, activityId: args.activityId, hours: args.hours, spentOn: args.spentOn, comment: args.comment,
      });
      await db.insertInto("time_entries").values(codec.encode(entry) as never).execute();
      return entry;
    },

    getTimeEntry: async ({ actorId, timeEntryId }) => {
      return loadFor(timeEntryId, actorId);
    },

    updateTimeEntry: async (args) => {
      const current = await loadFor(args.timeEntryId, args.actorId);
      await asMissing("TimeEntry", current.id, () => assertCanWrite(ctx, current.projectId, args.actorId, "time_entry.update"));
      await assertOwnOrAdmin(ctx, args.actorId, current.userId, "time");
      const { next, touched } = patch(updatable(B.UpdateTimeEntry), current, args);
      const merged = TimeEntry.parse(next);
      if (touched.length) await db.updateTable("time_entries").set(codec.encodeFields(merged, touched) as never).where("id", "=", merged.id).execute();
      return merged;
    },

    deleteTimeEntry: async ({ actorId, timeEntryId }) => {
      const current = await loadFor(timeEntryId, actorId);
      await asMissing("TimeEntry", current.id, () => assertCanWrite(ctx, current.projectId, actorId, "time_entry.delete"));
      await assertOwnOrAdmin(ctx, actorId, current.userId, "time");
      await db.deleteFrom("time_entries").where("id", "=", timeEntryId).execute();
    },

    listTimeEntries: async (args) => {
      // Read scoping: an issue/project filter must be one the actor can read; with
      // neither, a non-admin is confined to their own entries (no org-wide dump).
      const isAdmin = await isGlobalAdmin(ctx, args.actorId);
      if (!isAdmin) {
        if (args.issueId) await assertCanReadIssue(ctx, args.issueId, args.actorId);
        else if (args.projectId) await assertCanReadProject(ctx, args.projectId, args.actorId);
      }
      const ownOnly = !isAdmin && !args.projectId && !args.issueId;
      const effectiveUserId = ownOnly ? args.actorId : args.userId;
      let q = db.selectFrom("time_entries").selectAll().where(await entryVisible(args.actorId));
      if (args.projectId) q = q.where("project_id", "=", args.projectId);
      if (args.issueId) q = q.where("issue_id", "=", args.issueId);
      if (effectiveUserId) q = q.where("user_id", "=", effectiveUserId);
      if (args.activityId) q = q.where("activity_id", "=", args.activityId);
      if (args.spentOnFrom) q = q.where("spent_on", ">=", args.spentOnFrom);
      if (args.spentOnTo) q = q.where("spent_on", "<=", args.spentOnTo);

      const by = args.sortBy ?? "spentOn";
      const column = { hours: "hours", occurredAt: "occurred_at", spentOn: "spent_on" }[by];
      const page = await listPage(q, { name: `time ${by}`, keys: [{ by: sql.ref(column), dir: args.sortDirection ?? "asc" }] }, "id", args.pagination);
      return { items: page.items.map((r) => codec.decode(r)), nextCursor: page.nextCursor };
    },

    getTimeSummary: async (args) => {
      const isAdmin = await isGlobalAdmin(ctx, args.actorId);
      if (!isAdmin) {
        if (args.issueId) await assertCanReadIssue(ctx, args.issueId, args.actorId);
        else if (args.projectId) await assertCanReadProject(ctx, args.projectId, args.actorId);
      }
      const ownOnly = !isAdmin && !args.projectId && !args.issueId;
      const effectiveUserId = ownOnly ? args.actorId : args.userId;
      let q = db.selectFrom("time_entries").where(await entryVisible(args.actorId));
      if (args.projectId) q = q.where("project_id", "=", args.projectId);
      if (args.issueId) q = q.where("issue_id", "=", args.issueId);
      if (effectiveUserId) q = q.where("user_id", "=", effectiveUserId);
      if (args.spentOnFrom) q = q.where("spent_on", ">=", args.spentOnFrom);
      if (args.spentOnTo) q = q.where("spent_on", "<=", args.spentOnTo);

      const col = (
        { user: "user_id", activity: "activity_id", issue: "issue_id", project: "project_id", date: "spent_on" } as const
      )[args.groupBy];
      if (args.groupBy === "issue") q = q.where("issue_id", "is not", null);
      const rows = await q
        .select([sql.ref(col).as("key"), sql<number>`sum(hours)`.as("hours")])
        .groupBy(sql.ref(col))
        .execute();

      const groups = rows.map((r) => ({ key: String((r as { key: unknown }).key ?? ""), label: String((r as { key: unknown }).key ?? ""), hours: Number((r as { hours: unknown }).hours) }));

      // resolve human labels where cheap
      if (args.groupBy === "user" || args.groupBy === "issue" || args.groupBy === "project") {
        const ids = groups.map((g) => g.key).filter((k) => k.length > 0);
        if (ids.length) {
          if (args.groupBy === "user") {
            const us = await db.selectFrom("users").select(["id", "display_name"]).where("id", "in", ids).execute();
            const m = new Map(us.map((u) => [u.id, u.display_name]));
            for (const g of groups) g.label = m.get(g.key) ?? g.key;
          } else if (args.groupBy === "project") {
            const ps = await db.selectFrom("projects").select(["id", "name"]).where("id", "in", ids).execute();
            const m = new Map(ps.map((p) => [p.id, p.name]));
            for (const g of groups) g.label = m.get(g.key) ?? g.key;
          } else {
            const is = await db.selectFrom("issues").select(["id", "key", "number"]).where("id", "in", ids).execute();
            const m = new Map(is.map((i) => [i.id, `${i.key}-${i.number}`]));
            for (const g of groups) g.label = m.get(g.key) ?? g.key;
          }
        }
      }
      const totalHours = groups.reduce((s, g) => s + g.hours, 0);
      return { totalHours, groups };
    },
  };
}
