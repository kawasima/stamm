import { z } from "zod";
import { DateString, Hours, Id, PaginationParams } from "../schema/common.js";
import { TimeEntry } from "../schema/time-entry.js";
import { PaginatedResult, SortDirection } from "./common.js";

// ============================================================
// Time Entries
// ============================================================

/** Log a time entry */
export const CreateTimeEntry = z.function()
  .args(z.object({
    actorId: Id,
    projectId: Id,
    issueId: Id.optional(),
    userId: Id,
    activityId: Id,
    hours: Hours,
    spentOn: DateString,
    comment: z.string().max(1000).optional(),
  }))
  .returns(z.promise(TimeEntry));

/** Get a time entry by ID */
export const GetTimeEntry = z.function()
  .args(z.object({ actorId: Id, timeEntryId: Id }))
  .returns(z.promise(TimeEntry));

/** Update a time entry */
export const UpdateTimeEntry = z.function()
  .args(z.object({
    actorId: Id,
    timeEntryId: Id,
    activityId: Id.optional(),
    hours: Hours.optional(),
    spentOn: DateString.optional(),
    comment: z.string().max(1000).nullable().optional(),
  }))
  .returns(z.promise(TimeEntry));

/** Delete a time entry */
export const DeleteTimeEntry = z.function()
  .args(z.object({ actorId: Id, timeEntryId: Id }))
  .returns(z.promise(z.void()));

/** List time entries with filtering */
export const ListTimeEntries = z.function()
  .args(z.object({
    actorId: Id,
    projectId: Id.optional(),
    issueId: Id.optional(),
    userId: Id.optional(),
    activityId: Id.optional(),
    spentOnFrom: DateString.optional(),
    spentOnTo: DateString.optional(),
    sortBy: z.enum(["spentOn", "hours", "occurredAt"]).optional(),
    sortDirection: SortDirection.optional(),
    pagination: PaginationParams,
  }))
  .returns(z.promise(PaginatedResult(TimeEntry)));

// ============================================================
// Time Reporting / Aggregation
// ============================================================

/** Time summary grouped by specified dimension */
export const GetTimeSummary = z.function()
  .args(z.object({
    actorId: Id,
    projectId: Id.optional(),
    issueId: Id.optional(),
    userId: Id.optional(),
    spentOnFrom: DateString.optional(),
    spentOnTo: DateString.optional(),
    groupBy: z.enum(["user", "activity", "issue", "project", "date"]),
  }))
  .returns(z.promise(z.object({
    totalHours: Hours,
    groups: z.array(z.object({
      key: z.string(),
      label: z.string(),
      hours: Hours,
    })),
  })));
