import { z } from "zod";
import { DateString, HexColor, Timestamp, UrlString } from "../schema/common.js";

/**
 * What a connector hands over: issues and comments of another issue tracker in a
 * form that is no tracker's own. A connector reads its system and translates into
 * this; `applyChanges` writes it into a mirrored project. Nothing here knows about
 * GitHub, Redmine or Backlog.
 *
 * Each thing is told as it is now, whole. What it leaves out, it does not have:
 * an issue without a milestone has none, a label without a description has none,
 * and the copy here loses what it had. Where stamm cannot be without one (an
 * issue's type and priority, a label's colour), the first or plain one here
 * stands in.
 */

/**
 * A status over there. With a name it is matched to the status of that name here,
 * which is made if there is none. Without one (a system that only knows open and
 * closed) it stands for the first to-do or done status here.
 */
export const SourceStatus = z.object({
  name: z.string().min(1).max(100).optional(),
  closed: z.boolean(),
});

/** What the other system calls a label or a milestone by, whatever it is named. */
const ThingId = z.string().min(1).max(500);

export const SourceLabel = z.object({
  externalId: ThingId,
  name: z.string().min(1).max(100),
  color: HexColor.optional(),
  description: z.string().max(500).optional(),
});

export const SourceMilestone = z.object({
  externalId: ThingId,
  name: z.string().min(1).max(200),
  description: z.string().max(5000).optional(),
  dueDate: DateString.optional(),
  closed: z.boolean(),
});

/** A login in the other system. */
const Login = z.string().min(1).max(200);

export const SourceIssue = z.object({
  /** Stable for the issue's lifetime; what a later run recognises it by. */
  externalId: z.string().min(1).max(500),
  /** What people call it: "#123", "PROJ-12". */
  key: z.string().min(1).max(100),
  url: UrlString,
  title: z.string().min(1).max(500),
  body: z.string().optional(),
  author: Login,
  assignees: z.array(Login).default([]),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  /** The status it is in now. */
  status: SourceStatus,
  closedAt: Timestamp.optional(),
  /** The status it was created in, when the system says. */
  initialStatus: SourceStatus.optional(),
  /** Every change of status since it was created, when the system keeps them. */
  statusChanges: z.array(z.object({ at: Timestamp, status: SourceStatus })).optional(),
  /** Tracker or issue type. */
  type: z.object({ name: z.string().min(1).max(100) }).optional(),
  priority: z.object({ name: z.string().min(1).max(100) }).optional(),
  labels: z.array(SourceLabel).default([]),
  milestone: SourceMilestone.optional(),
  /** Its parent. One outside what is mirrored is no parent here. */
  parentExternalId: z.string().min(1).max(500).optional(),
  startDate: DateString.optional(),
  dueDate: DateString.optional(),
});

export const SourceComment = z.object({
  externalId: z.string().min(1).max(500),
  url: UrlString,
  issueExternalId: z.string().min(1).max(500),
  body: z.string().optional(),
  author: Login,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});

/**
 * What changed over there since a cursor: each issue and comment as it is now.
 * Labels and milestones are told as all there are, when the connector can tell
 * them whole: one here that stands for none of them is gone over there, and
 * goes here too. Without the list, only those the issues name are written.
 */
export const SourceChanges = z.object({
  issues: z.array(SourceIssue),
  comments: z.array(SourceComment),
  labels: z.array(SourceLabel).optional(),
  milestones: z.array(SourceMilestone).optional(),
});

export type SourceStatus = z.infer<typeof SourceStatus>;
export type SourceLabel = z.infer<typeof SourceLabel>;
export type SourceMilestone = z.infer<typeof SourceMilestone>;
export type SourceIssue = z.infer<typeof SourceIssue>;
export type SourceComment = z.infer<typeof SourceComment>;
export type SourceChanges = z.infer<typeof SourceChanges>;
/** As a connector writes it, before defaults are filled in. */
export type SourceChangesInput = z.input<typeof SourceChanges>;

/** Reads one kind of issue tracker. */
export interface Connector {
  /** Names the kind of system, as a mirror records it: "github". */
  system: string;
  /** The system's name as people write it: "GitHub". */
  label: string;
  /** Where `source` lives and what to call its copy. `source` is the connector's own way to name a project. */
  describe(source: string): { sourceUrl: string; name: string };
  /**
   * Everything that changed since `cursor`, or everything there is without one.
   * An issue has changed when anything told of it has, its parent included.
   * The cursor returned must not skip anything that changes while this runs;
   * handing the same change over twice is fine.
   */
  fetch(source: string, cursor?: string): Promise<{ changes: SourceChangesInput; cursor: string; notes?: Record<string, number> }>;
}
