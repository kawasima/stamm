import { DefaultStatusSetting, WorkflowTransition } from "../../schema/index.js";
import type { WorkflowTransition as WorkflowTransitionT } from "../../schema/index.js";
import type { Behaviors } from "../../mcp/behaviors.js";
import type { Ctx } from "../ctx.js";
import { NotFoundError } from "../errors.js";
import { makeCodec } from "../db/codec.js";
import { assertCanReadProject, assertGlobalAdmin, assertNotMirrored } from "../permissions.js";
import { TRANSITION_ROLES, writeList } from "../id-lists.js";
import { withRoles } from "../workflow.js";
import { inTransaction } from "../tx.js";

type WorkflowConfigMethods =
  | "listWorkflowTransitions"
  | "setWorkflowTransitions"
  | "getDefaultStatus"
  | "setDefaultStatus";

export function workflowConfigBehaviors(ctx: Ctx): Pick<Behaviors, WorkflowConfigMethods> {
  const db = ctx.db;
  const dssCodec = makeCodec(DefaultStatusSetting);

  return {
    listWorkflowTransitions: async ({ actorId, projectId, issueTypeId, fromStatusId }) => {
      await assertCanReadProject(ctx, projectId, actorId);
      let q = db.selectFrom("workflow_transitions").selectAll().where("project_id", "=", projectId);
      if (issueTypeId) q = q.where("issue_type_id", "=", issueTypeId);
      if (fromStatusId) q = q.where("from_status_id", "=", fromStatusId);
      const rows = await q.orderBy("id").execute();
      return { transitions: await withRoles(db, rows) };
    },

    setWorkflowTransitions: async ({ actorId, projectId, issueTypeId, transitions }) => {
      await assertGlobalAdmin(ctx, actorId);
      await assertNotMirrored(ctx, projectId);
      const created: WorkflowTransitionT[] = [];
      await inTransaction(db, async (trx) => {
        await trx
          .deleteFrom("workflow_transitions")
          .where("project_id", "=", projectId)
          .where("issue_type_id", "=", issueTypeId)
          .execute();
        for (const t of transitions) {
          const wt = WorkflowTransition.parse({
            id: ctx.genId(),
            projectId,
            issueTypeId,
            fromStatusId: t.fromStatusId,
            toStatusId: t.toStatusId,
            roleIds: t.roleIds,
          });
          await trx.insertInto("workflow_transitions").values({
            id: wt.id, project_id: projectId, issue_type_id: issueTypeId, from_status_id: wt.fromStatusId, to_status_id: wt.toStatusId,
          }).execute();
          await writeList(ctx, trx, TRANSITION_ROLES, wt.id, wt.roleIds);
          created.push(wt);
        }
      });
      return { transitions: created };
    },

    getDefaultStatus: async ({ actorId, projectId, issueTypeId }) => {
      await assertCanReadProject(ctx, projectId, actorId);
      const row = await db
        .selectFrom("default_status_settings")
        .selectAll()
        .where("project_id", "=", projectId)
        .where("issue_type_id", "=", issueTypeId)
        .executeTakeFirst();
      if (!row) throw new NotFoundError("DefaultStatusSetting", `${projectId}/${issueTypeId}`);
      return dssCodec.decode(row);
    },

    setDefaultStatus: async ({ actorId, projectId, issueTypeId, statusId }) => {
      await assertGlobalAdmin(ctx, actorId);
      await assertNotMirrored(ctx, projectId);
      const existing = await db
        .selectFrom("default_status_settings")
        .select("id")
        .where("project_id", "=", projectId)
        .where("issue_type_id", "=", issueTypeId)
        .executeTakeFirst();
      const dss = DefaultStatusSetting.parse({ id: existing?.id ?? ctx.genId(), projectId, issueTypeId, statusId });
      if (existing) {
        await db.updateTable("default_status_settings").set(dssCodec.encode(dss) as never).where("id", "=", dss.id).execute();
      } else {
        await db.insertInto("default_status_settings").values(dssCodec.encode(dss) as never).execute();
      }
      return dss;
    },
  };
}
