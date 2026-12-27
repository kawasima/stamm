import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { DateString } from "../schema/common.js";
import * as B from "../behavior/index.js";
import type { Behaviors } from "./behaviors.js";
import { contractArgs, declaredResult } from "./contract.js";
import { injectActor, stripActor } from "./identity.js";

/**
 * Compound issue update: the behavior layer models each satellite (assignees,
 * labels, milestone, ...) as its own Set* operation, but agents want to change
 * several at once. This tool accepts UpdateIssue's core fields plus the
 * satellites and fans out to the behaviors for whichever fields were supplied,
 * then returns the re-hydrated issue. Like every update, a field left out stays as
 * it is and one given null is taken away. The sub-steps run in one transaction when
 * the backend offers {@link Behaviors.atomically}: if any of them fails, none of
 * the changes are kept.
 */
const arg = (contract: Parameters<typeof contractArgs>[0], field: string) => (contractArgs(contract)[field] as z.ZodTypeAny).optional();
const CORE = contractArgs(B.UpdateIssue);
const inputShape = {
  ...CORE,
  assigneeIds: arg(B.SetIssueAssignees, "assigneeIds"),
  labelIds: arg(B.SetIssueLabels, "labelIds"),
  categoryId: arg(B.SetIssueCategory, "categoryId"),
  milestoneId: arg(B.SetIssueMilestone, "milestoneId"),
  parentIssueId: arg(B.SetIssueParent, "parentIssueId"),
  iterationId: arg(B.SetIssueIteration, "iterationId"),
  startDate: DateString.nullable().optional(),
  dueDate: DateString.nullable().optional(),
  estimatedHours: arg(B.SetIssueEstimation, "estimatedHours"),
  doneRatio: arg(B.SetIssueProgress, "doneRatio"),
} satisfies z.ZodRawShape;

type Args = z.infer<z.ZodObject<typeof inputShape>>;

const CORE_FIELDS = Object.keys(CORE).filter((f) => f !== "actorId" && f !== "issueId") as (keyof Args)[];

export function registerIssueUpdateTool(server: McpServer, behaviors: Behaviors, pinnedActorId?: string): void {
  server.registerTool(
    "issue_update",
    {
      description:
        "Update an issue: core fields (subject, description, type, priority, visibility) " +
        "and satellites (assignees, labels, category, milestone, parent, iteration, " +
        "schedule, estimation, progress) in one call. Only supplied fields change.",
      inputSchema: stripActor(inputShape, pinnedActorId),
      annotations: { idempotentHint: true },
    },
    async (raw) => {
      const a = injectActor(raw as Record<string, unknown>, pinnedActorId) as Args & { actorId: string; issueId: string };
      const { actorId, issueId } = a;

      const apply = async (b: Behaviors) => {
        if (CORE_FIELDS.some((f) => a[f] !== undefined)) {
          await b.updateIssue(Object.fromEntries([["actorId", actorId], ["issueId", issueId], ...CORE_FIELDS.map((f) => [f, a[f]])]) as never);
        }
        if (a.assigneeIds !== undefined) await b.setIssueAssignees({ actorId, issueId, assigneeIds: a.assigneeIds });
        if (a.labelIds !== undefined) await b.setIssueLabels({ actorId, issueId, labelIds: a.labelIds });
        if (a.categoryId !== undefined) await b.setIssueCategory({ actorId, issueId, categoryId: a.categoryId });
        if (a.milestoneId !== undefined) await b.setIssueMilestone({ actorId, issueId, milestoneId: a.milestoneId });
        if (a.parentIssueId !== undefined) await b.setIssueParent({ actorId, childIssueId: issueId, parentIssueId: a.parentIssueId });
        if (a.iterationId !== undefined) await b.setIssueIteration({ actorId, issueId, iterationId: a.iterationId });
        if (a.startDate !== undefined || a.dueDate !== undefined) {
          // A schedule is set whole, so the date not given is the one it has now.
          const now = (await b.getIssueDetail({ actorId, issueId })).schedule;
          const date = (told: string | null | undefined, had: string | undefined) => (told === undefined ? had : told ?? undefined);
          await b.setIssueSchedule({ actorId, issueId, startDate: date(a.startDate, now?.startDate), dueDate: date(a.dueDate, now?.dueDate) });
        }
        if (a.estimatedHours !== undefined) await b.setIssueEstimation({ actorId, issueId, estimatedHours: a.estimatedHours });
        if (a.doneRatio !== undefined) await b.setIssueProgress({ actorId, issueId, doneRatio: a.doneRatio });
      };
      await (behaviors.atomically ? behaviors.atomically(apply) : apply(behaviors));

      const issue = declaredResult(B.GetIssueDetail, await behaviors.getIssueDetail({ actorId, issueId })) as Record<string, unknown>;
      return {
        content: [{ type: "text", text: JSON.stringify(issue) }],
        structuredContent: issue,
      };
    },
  );
}
