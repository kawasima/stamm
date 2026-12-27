import { z } from "zod";
import { Event, Id, Resource, UrlString } from "./common.js";

/**
 * Names the kind of system a project is copied from ("github", "redmine", ...).
 * Free text, so a new connector needs no change here.
 */
export const MirrorSystem = z.string().min(1).max(50).regex(/^[a-z0-9-]+$/);

/**
 * Marks a project as a one-way copy of a project in another issue tracker.
 * While this exists, only the sync may write issues and what hangs off them;
 * everyone else reads. The other system is where changes are made.
 */
export const ProjectMirror = Resource.extend({
  projectId: Id,
  system: MirrorSystem,
  /** The project's page in the other system. */
  sourceUrl: UrlString,
  /** Writes what has no stamm user of its own. */
  syncUserId: Id,
});

/** Which issue over there an issue here is the copy of. */
export const ExternalIssue = Resource.extend({
  mirrorId: Id,
  issueId: Id,
  /** What the other system calls it, stable for its lifetime. */
  externalId: z.string().min(1).max(500),
  /** What people call it there: "#123", "PROJ-12". */
  externalKey: z.string().min(1).max(100),
  externalUrl: UrlString,
});

/** Which comment over there a comment here is the copy of. */
export const ExternalComment = Resource.extend({
  mirrorId: Id,
  commentId: Id,
  externalId: z.string().min(1).max(500),
  externalUrl: UrlString,
});

/** Whose texts and assignments in the other system belong to which user here. */
export const ExternalUser = Resource.extend({
  mirrorId: Id,
  externalLogin: z.string().min(1).max(200),
  userId: Id,
});

/** What a mirror copies, besides issues and comments, as things of their own over there. */
export const ExternalKind = z.enum(["label", "milestone"]);

/**
 * Which label or milestone over there one here is the copy of. Names change over
 * there; what the other system calls it by does not.
 */
export const ExternalRef = Resource.extend({
  mirrorId: Id,
  kind: ExternalKind,
  /** The label or milestone here. */
  targetId: Id,
  externalId: z.string().min(1).max(500),
});

export const SyncOutcome = z.enum(["succeeded", "failed"]);

/**
 * One run of the sync, recorded when it ended. The cursor of the latest run that
 * succeeded is where the next one reads from; a failed run has none, so nothing
 * it may have missed is skipped.
 */
export const SyncRun = Event.extend({
  mirrorId: Id,
  outcome: SyncOutcome,
  /** Opaque to stamm; the connector's own mark of how far it has read. */
  cursor: z.string().max(1000).optional(),
  /** Counts of what the run did, by name. */
  report: z.record(z.number().int()),
  /** Why it failed. */
  error: z.string().max(2000).optional(),
});

/** What a reader is told about a mirrored project. */
export const MirrorInfo = z.object({
  system: MirrorSystem,
  sourceUrl: UrlString,
  /** When the last run that succeeded ended. */
  lastSyncedAt: z.string().optional(),
});

/** What a reader is told about where a mirrored issue comes from. */
export const ExternalInfo = z.object({
  system: MirrorSystem,
  key: z.string(),
  url: UrlString,
});

export type MirrorSystem = z.infer<typeof MirrorSystem>;
export type ProjectMirror = z.infer<typeof ProjectMirror>;
export type ExternalIssue = z.infer<typeof ExternalIssue>;
export type ExternalComment = z.infer<typeof ExternalComment>;
export type ExternalUser = z.infer<typeof ExternalUser>;
export type SyncOutcome = z.infer<typeof SyncOutcome>;
export type SyncRun = z.infer<typeof SyncRun>;
export type MirrorInfo = z.infer<typeof MirrorInfo>;
export type ExternalInfo = z.infer<typeof ExternalInfo>;
