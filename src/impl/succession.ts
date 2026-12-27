import type { Kysely } from "kysely";
import type { Database } from "./db/schema.js";
import type { Ctx } from "./ctx.js";
import { ValidationError } from "./errors.js";
import { IssueSchedule } from "../schema/index.js";
import { makeCodec } from "./db/codec.js";
import { recordScheduleChange } from "./issue-events.js";

/**
 * Issues that come one after another: "A precedes B", or said the other way, "B
 * follows A", with a delay in days. As in Redmine, B may start the day after A
 * ends (its due date, or its start date when it has none), `delay` days later
 * still; a change to A that would leave B starting too soon pushes B later,
 * keeping how long B takes, and so on down the line. Nothing is ever pulled
 * earlier: a gap someone left stays. Days are calendar days.
 */

const scheduleCodec = makeCodec(IssueSchedule);
const DAY = 86_400_000;
const LAST_DAY = Date.parse("9999-12-31T00:00:00Z");
/** `n` days after `date`, or undefined past the last day a date can be. */
const addDays = (date: string, n: number): string | undefined => {
  const t = Date.parse(`${date}T00:00:00Z`) + n * DAY;
  return Number.isFinite(t) && t >= 0 && t <= LAST_DAY ? new Date(t).toISOString().slice(0, 10) : undefined;
};
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

/** Whether a relation of this type puts one issue after another. */
export const isSuccession = (relationType: string): boolean => relationType === "precedes" || relationType === "follows";

/** Which of the two comes first, for a relation that puts one after the other. */
export const orderOf = (r: { issueId: string; relatedIssueId: string; relationType: string }): { first: string; then: string } =>
  r.relationType === "precedes" ? { first: r.issueId, then: r.relatedIssueId } : { first: r.relatedIssueId, then: r.issueId };

/** The issues that come right after `issueId`, with their delays, however each relation says it. */
async function nextOf(exec: Kysely<Database>, issueId: string): Promise<{ id: string; delay: number }[]> {
  const rows = await exec.selectFrom("issue_relations").select(["issue_id", "related_issue_id", "relation_type", "delay"])
    .where((eb) => eb.or([
      eb.and([eb("issue_id", "=", issueId), eb("relation_type", "=", "precedes")]),
      eb.and([eb("related_issue_id", "=", issueId), eb("relation_type", "=", "follows")]),
    ]))
    .execute();
  return rows.map((r) => ({ id: r.relation_type === "precedes" ? r.related_issue_id : r.issue_id, delay: r.delay ?? 0 }));
}

/** Refuse putting `then` after `first` when `first` already comes after `then`, however far down. */
export async function assertNoLoop(exec: Kysely<Database>, first: string, then: string): Promise<void> {
  const seen = new Set<string>();
  const todo = [then];
  while (todo.length > 0) {
    const at = todo.pop()!;
    if (at === first) throw new ValidationError("It would make an issue come after itself");
    if (seen.has(at)) continue;
    seen.add(at);
    todo.push(...(await nextOf(exec, at)).map((n) => n.id));
  }
}

/**
 * Push what comes after `issueId` later where it would start too soon, written as
 * `actorId` with its change of schedule recorded. A follower in a mirrored project
 * is left alone, unless the sync is writing: its dates are the other system's.
 * Call it inside the transaction that changed `issueId`.
 */
export async function pushFollowers(ctx: Ctx, exec: Kysely<Database>, issueId: string, actorId: string, along: ReadonlySet<string> = new Set([issueId])): Promise<void> {
  const own = await exec.selectFrom("issue_schedules").select(["start_date", "due_date"]).where("issue_id", "=", issueId).executeTakeFirst();
  const end = own?.due_date ?? own?.start_date;
  if (!end) return;
  for (const next of await nextOf(exec, issueId)) {
    if (along.has(next.id)) continue;
    const issue = await exec.selectFrom("issues").select("project_id").where("id", "=", next.id).executeTakeFirst();
    if (!issue) continue;
    if (!ctx.sync && (await exec.selectFrom("project_mirrors").select("id").where("project_id", "=", issue.project_id).executeTakeFirst())) continue;
    const soonest = addDays(end, next.delay + 1);
    if (!soonest) continue;
    const had = await exec.selectFrom("issue_schedules").select(["start_date", "due_date"]).where("issue_id", "=", next.id).executeTakeFirst();
    const start = had?.start_date ?? undefined;
    const due = had?.due_date ?? undefined;
    if (start !== undefined && start >= soonest) continue;
    // It keeps how long it takes; with no start, a due date that comes too soon moves up to the start.
    const dueDate = due === undefined ? undefined : start !== undefined ? addDays(due, daysBetween(start, soonest)) : due < soonest ? soonest : due;
    // Moved past the last day a date can be, it stays where it is.
    if (due !== undefined && dueDate === undefined) continue;
    const value = IssueSchedule.parse({ id: ctx.genId(), issueId: next.id, startDate: soonest, ...(dueDate ? { dueDate } : {}) });
    await exec.deleteFrom("issue_schedules").where("issue_id", "=", next.id).execute();
    await exec.insertInto("issue_schedules").values(scheduleCodec.encode(value) as never).execute();
    await recordScheduleChange(ctx, exec, { issueId: next.id, projectId: issue.project_id, userId: actorId, from: { startDate: start, dueDate: due }, to: { startDate: soonest, dueDate } });
    await pushFollowers(ctx, exec, next.id, actorId, new Set([...along, next.id]));
  }
}
