import { z } from "zod";
import { DateString, Id, PaginationParams } from "../schema/common.js";
import { ActivityEntry, ActivityAction } from "../schema/activity.js";
import { PaginatedResult } from "./common.js";

// ============================================================
// Activity Log (read-only — entries are created implicitly by other operations)
//
// ActivityEntry is the canonical timeline and the source of derived
// createdAt / updatedAt for entities (see schema/activity.ts). Issue time-based
// sorts/filters (ListIssues.sortBy "createdAt"/"updatedAt", IssueFilter
// created*/updated*) resolve here, not against the Issue body.
// ============================================================

/** List activity entries (project-scoped activity feed) */
export const ListActivities = z.function()
  .args(z.object({
    actorId: Id,
    projectId: Id.optional(),
    userId: Id.optional(),
    action: ActivityAction.optional(),
    targetType: z.string().optional(),
    targetId: Id.optional(),
    occurredAfter: DateString.optional(),
    occurredBefore: DateString.optional(),
    pagination: PaginationParams,
  }))
  .returns(z.promise(PaginatedResult(ActivityEntry)));

/**
 * Where a follower of changes stands: opaque, and only moves forward. It counts the
 * order things were recorded in, which is not always the order they happened in:
 * the sync writes what happened over there at the time it happened.
 */
export const ActivityCursor = z.string().regex(/^\d+$/).max(20);

/**
 * What was recorded after `after`, oldest first, of what the actor may read (ADR-0013).
 * Without `after` it returns nothing and where things stand now: a follower starts
 * from here. Each item carries the cursor to resume after it.
 */
export const ListNewActivity = z.function()
  .args(z.object({
    actorId: Id,
    after: ActivityCursor.optional(),
    /** At most this many items (default 100). */
    limit: z.number().int().min(1).max(500).optional(),
  }))
  .returns(z.promise(z.object({
    items: z.array(z.object({ cursor: ActivityCursor, entry: ActivityEntry })),
    /** Where to read from next, past what was left out as unreadable too. */
    cursor: ActivityCursor,
  })));

/** Get a single activity entry by ID */
export const GetActivity = z.function()
  .args(z.object({ actorId: Id, activityId: Id }))
  .returns(z.promise(ActivityEntry));
