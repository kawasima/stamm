import { z } from "zod";
import {
  DateString,
  Event,
  Hours,
  Id,
  IssueKey,
  LongTermEvent,
  MarkdownContent,
  Percentage,
  Resource,
} from "./common.js";
import { CustomFieldValue } from "./custom-field.js";
import { Iteration } from "./iteration.js";
import { IssueRelation } from "./issue-relation.js";
import { Label } from "./label.js";
import { UserRef } from "./user.js";
import { Category } from "./category.js";
import { Milestone } from "./milestone.js";
import { ExternalInfo } from "./mirror.js";

// ============================================================
// Issue - Long-Term Event
// ============================================================

export const IssueVisibility = z.enum(["public", "private"]);

// Issue is a LongTermEvent whose lifecycle status IS its workflow status.
// We omit the inherited string `status` and replace it with `statusId`, a
// reference to a Status resource (see status.ts). The current status lives on
// the Issue body (single-generation table pattern); the change history is
// captured as IssueStatusChange events below.
export const Issue = LongTermEvent
  .omit({ status: true })
  .merge(IssueKey)
  .extend({
    projectId: Id,
    issueTypeId: Id,
    priorityId: Id,
    statusId: Id,

    subject: z.string().min(1).max(500),
    description: MarkdownContent.optional(),
    authorId: Id,
    visibility: IssueVisibility.default("public"),

    customFields: z.array(CustomFieldValue).max(200).default([]),
  });

/**
 * Issue status change (E) - append-only history of status transitions. The first
 * one is the issue entering its initial status when it is created, and has no
 * `fromStatusId`, so the history alone says which status an issue had when.
 */
export const IssueStatusChange = Event.extend({
  issueId: Id,
  fromStatusId: Id.optional(),
  toStatusId: Id,
  userId: Id,
});

/** Issue schedule change (E) - append-only history of start/due date changes */
export const IssueScheduleChange = Event.extend({
  issueId: Id,
  fromStartDate: DateString.optional(),
  toStartDate: DateString.optional(),
  fromDueDate: DateString.optional(),
  toDueDate: DateString.optional(),
  userId: Id,
});

/** Issue estimation change (E) - append-only history of estimate changes */
export const IssueEstimationChange = Event.extend({
  issueId: Id,
  fromHours: Hours.optional(),
  toHours: Hours,
  userId: Id,
});

/** The kinds of change an issue's history records. Each is one Event type. */
export const IssueChangeKind = z.enum(["status", "schedule", "estimation"]);

/** Any recorded change of an issue, tagged with its kind. */
export const IssueChange = z.discriminatedUnion("kind", [
  IssueStatusChange.extend({ kind: z.literal("status") }),
  IssueScheduleChange.extend({ kind: z.literal("schedule") }),
  IssueEstimationChange.extend({ kind: z.literal("estimation") }),
]);

// ============================================================
// Current state (R) - intersection entities
// ============================================================

/** Current assignees (R) - 1:N for multiple assignees */
export const IssueAssignee = Resource.extend({
  issueId: Id,
  assigneeId: Id,
});

/** Current schedule (R) */
export const IssueSchedule = Resource.extend({
  issueId: Id,
  startDate: DateString.optional(),
  dueDate: DateString.optional(),
});

/** Current estimation (R) */
export const IssueEstimation = Resource.extend({
  issueId: Id,
  estimatedHours: Hours,
});

/** Current progress (R) */
export const IssueProgress = Resource.extend({
  issueId: Id,
  doneRatio: Percentage,
});

// ============================================================
// Compound read models (derived — not persisted)
//
// The write side is compound (CreateIssue sets assignees/labels/etc. in one
// call) but the read side was not: GetIssue returned the bare Issue and every
// satellite needed its own call (N+1). These read models join an Issue with its
// bounded satellites so a UI can render a card / detail page in one round-trip.
//
// Unbounded collections (comments, attachments, time-entries, child issues,
// status history, activity) are deliberately NOT embedded — they stay behind
// their own paginated List* operations.
// ============================================================

/**
 * Fully-hydrated issue for a detail view. Arrays are always present (possibly
 * empty); 0..1 satellites are optional. Used by GetIssueDetail.
 */
/** An issue as a reader gets it: with where it comes from, when it is a copy of one elsewhere. */
export const IssueSeen = Issue.extend({
  /** Present when the issue mirrors one in another system, which is where it is changed. */
  external: ExternalInfo.optional(),
});

export const IssueDetail = IssueSeen.extend({
  // Satellites that reference another resource are hydrated into that resource
  // (the link rows are an internal detail — a consumer wants the label's name,
  // the assignee's display name, the milestone's title) so a detail view renders
  // in one round-trip rather than N+1 lookups.
  assignees: z.array(UserRef), // 1:N — the assigned users
  labels: z.array(Label), // 1:N
  watchers: z.array(UserRef), // 1:N — the watching users
  relations: z.array(IssueRelation), // 1:N (carries relatedIssueId + type; kept as-is)
  category: Category.optional(), // 0..1
  milestone: Milestone.optional(),
  iteration: Iteration.optional(),
  parent: Issue.optional(), // the parent issue
  schedule: IssueSchedule.optional(), // value satellite — already self-contained
  estimation: IssueEstimation.optional(),
  progress: IssueProgress.optional(),
});

/**
 * Partially-hydrated issue for list rows. Every satellite is optional: it is
 * populated only when requested via ListIssues `include`. For arrays,
 * `undefined` means "not requested" and `[]` means "requested, none exist".
 */
export const IssueListItem = IssueSeen.extend({
  // Satellites are hydrated into their target resource, exactly as IssueDetail.
  assignees: z.array(UserRef).optional(),
  labels: z.array(Label).optional(),
  watchers: z.array(UserRef).optional(),
  relations: z.array(IssueRelation).optional(),
  category: Category.optional(),
  milestone: Milestone.optional(),
  iteration: Iteration.optional(),
  parent: Issue.optional(),
  schedule: IssueSchedule.optional(),
  estimation: IssueEstimation.optional(),
  progress: IssueProgress.optional(),
});

/** Satellites embeddable into ListIssues rows via `include`. */
export const IssueInclude = z.enum([
  "assignees",
  "labels",
  "watchers",
  "relations",
  "category",
  "milestone",
  "iteration",
  "parent",
  "schedule",
  "estimation",
  "progress",
]);

export type IssueVisibility = z.infer<typeof IssueVisibility>;
export type Issue = z.infer<typeof Issue>;
export type IssueStatusChange = z.infer<typeof IssueStatusChange>;
export type IssueScheduleChange = z.infer<typeof IssueScheduleChange>;
export type IssueEstimationChange = z.infer<typeof IssueEstimationChange>;
export type IssueAssignee = z.infer<typeof IssueAssignee>;
export type IssueSchedule = z.infer<typeof IssueSchedule>;
export type IssueEstimation = z.infer<typeof IssueEstimation>;
export type IssueProgress = z.infer<typeof IssueProgress>;
export type IssueSeen = z.infer<typeof IssueSeen>;
export type IssueDetail = z.infer<typeof IssueDetail>;
export type IssueListItem = z.infer<typeof IssueListItem>;
export type IssueInclude = z.infer<typeof IssueInclude>;
export type IssueChangeKind = z.infer<typeof IssueChangeKind>;
export type IssueChange = z.infer<typeof IssueChange>;
