import { sql } from "kysely";
import { Milestone } from "../../schema/index.js";
import type { Milestone as MilestoneT } from "../../schema/index.js";
import type { Behaviors } from "../../mcp/behaviors.js";
import type { Ctx } from "../ctx.js";
import { NotFoundError } from "../errors.js";
import { makeCodec } from "../db/codec.js";
import { assertCanWrite, assertCanReadProject } from "../permissions.js";
import { asMissing, issueVisible } from "../issue-visibility.js";
import { inTransaction } from "../tx.js";
import { assertNotHeldAsValue } from "./custom-field.js";
import { listPage, nullsLast, text } from "../listing.js";

type MilestoneMethods =
  | "createMilestone" | "getMilestone" | "updateMilestone" | "deleteMilestone" | "listMilestones"
  | "closeMilestone" | "reopenMilestone" | "lockMilestone" | "getMilestoneProgress";

export function milestoneBehaviors(ctx: Ctx): Pick<Behaviors, MilestoneMethods> {
  const db = ctx.db;
  const codec = makeCodec(Milestone);

  const load = async (id: string): Promise<MilestoneT> => {
    const row = await db.selectFrom("milestones").selectAll().where("id", "=", id).executeTakeFirst();
    if (!row) throw new NotFoundError("Milestone", id);
    return codec.decode(row);
  };
  /** Write `m`; the fields named in `cleared` become empty, which a value left out would not. */
  const save = async (m: MilestoneT, cleared: string[] = []): Promise<MilestoneT> => {
    const emptied = Object.fromEntries(cleared.map((f) => [f.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), null]));
    await db.updateTable("milestones").set({ ...emptied, ...codec.encode(m) } as never).where("id", "=", m.id).execute();
    return m;
  };

  return {
    createMilestone: async (args) => {
      await assertCanWrite(ctx, args.projectId, args.actorId, "milestone.manage");
      const m = Milestone.parse({
        id: ctx.genId(), projectId: args.projectId, name: args.name, description: args.description,
        status: "open", startDate: args.startDate, dueDate: args.dueDate, sortOrder: args.sortOrder,
      });
      await db.insertInto("milestones").values(codec.encode(m) as never).execute();
      return m;
    },

    getMilestone: async ({ actorId, milestoneId }) => {
      const m = await load(milestoneId);
      await asMissing("Milestone", m.id, () => assertCanReadProject(ctx, m.projectId, actorId));
      return m;
    },

    updateMilestone: async (args) => {
      const m = await load(args.milestoneId);
      await asMissing("Milestone", m.id, () => assertCanWrite(ctx, m.projectId, args.actorId, "milestone.manage"));
      const next: Record<string, unknown> = { ...m };
      const cleared: string[] = [];
      for (const f of ["name", "description", "startDate", "dueDate", "releaseDate", "sortOrder"] as const) {
        const v = (args as Record<string, unknown>)[f];
        if (v === null) {
          delete next[f];
          cleared.push(f);
        } else if (v !== undefined) next[f] = v;
      }
      return save(Milestone.parse(next), cleared);
    },

    deleteMilestone: async ({ actorId, milestoneId }) => {
      const m = await load(milestoneId);
      await asMissing("Milestone", m.id, () => assertCanWrite(ctx, m.projectId, actorId, "milestone.manage"));
      await inTransaction(db, async (trx) => {
        await assertNotHeldAsValue(trx, "version", milestoneId);
        await trx.deleteFrom("milestones").where("id", "=", milestoneId).execute();
      });
    },

    listMilestones: async ({ actorId, projectId, status, sortBy, sortDirection, pagination }) => {
      await assertCanReadProject(ctx, projectId, actorId);
      const dir = sortDirection ?? "asc";
      const by = sortBy ?? "sortOrder";
      const keys = { name: [text("name", dir)], dueDate: nullsLast(sql.ref("due_date"), dir), sortOrder: [{ by: sql.ref("sort_order"), dir }] }[by];
      let q = db.selectFrom("milestones").selectAll().where("project_id", "=", projectId);
      if (status) q = q.where("status", "=", status);
      const page = await listPage(q, { name: `milestones ${by}`, keys }, "id", pagination);
      return { items: page.items.map((r) => codec.decode(r)), nextCursor: page.nextCursor };
    },

    closeMilestone: async ({ actorId, milestoneId, releaseDate }) => {
      const m = await load(milestoneId);
      await asMissing("Milestone", m.id, () => assertCanWrite(ctx, m.projectId, actorId, "milestone.manage"));
      return save(Milestone.parse({ ...m, status: "closed", ...(releaseDate !== undefined ? { releaseDate } : {}) }));
    },

    reopenMilestone: async ({ actorId, milestoneId }) => {
      const m = await load(milestoneId);
      await asMissing("Milestone", m.id, () => assertCanWrite(ctx, m.projectId, actorId, "milestone.manage"));
      return save(Milestone.parse({ ...m, status: "open" }));
    },

    lockMilestone: async ({ actorId, milestoneId }) => {
      const m = await load(milestoneId);
      await asMissing("Milestone", m.id, () => assertCanWrite(ctx, m.projectId, actorId, "milestone.manage"));
      return save(Milestone.parse({ ...m, status: "locked" }));
    },

    getMilestoneProgress: async ({ actorId, milestoneId }) => {
      const m = await load(milestoneId); // existence
      await asMissing("Milestone", m.id, () => assertCanReadProject(ctx, m.projectId, actorId));
      const rows = await db
        .selectFrom("issue_milestones as im")
        .innerJoin("issues as i", "i.id", "im.issue_id")
        .innerJoin("statuses as s", "s.id", "i.status_id")
        .where(await issueVisible(ctx, actorId, "i"))
        .select(["s.category as category", (eb) => eb.fn.countAll().as("cnt")])
        .where("im.milestone_id", "=", milestoneId)
        .groupBy("s.category")
        .execute();
      let total = 0;
      let closed = 0;
      for (const r of rows) {
        const cnt = Number(r.cnt);
        total += cnt;
        if (r.category === "done") closed += cnt;
      }
      const completionPercentage = total === 0 ? 0 : Math.round((closed / total) * 100);
      return { milestoneId, totalIssues: total, openIssues: total - closed, closedIssues: closed, completionPercentage };
    },
  };
}
