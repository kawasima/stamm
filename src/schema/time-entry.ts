import { z } from "zod";
import { DateString, Event, Hours, Id } from "./common.js";

// ============================================================
// Event (E) - logging time is an event
// ============================================================

export const TimeEntry = Event.extend({
  projectId: Id,
  issueId: Id.optional(),
  userId: Id,
  /** What kind of work it was, as the client names it; stamm keeps no list of kinds. */
  activityId: Id,
  hours: Hours,
  spentOn: DateString,
  comment: z.string().max(1000).optional(),
});

export type TimeEntry = z.infer<typeof TimeEntry>;
