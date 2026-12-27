import { z } from "zod";
import { Id, PaginationParams, UrlString } from "../schema/common.js";
import {
  ExternalComment,
  ExternalIssue,
  ExternalKind,
  ExternalRef,
  ExternalUser,
  MirrorSystem,
  ProjectMirror,
  SyncOutcome,
  SyncRun,
} from "../schema/mirror.js";
import { PaginatedResult } from "./common.js";

// ============================================================
// Mirrored projects (ADR-0012)
//
// Only the sync writes here, in-process. Of these, the MCP layer exposes
// ListSyncRuns alone; a project and an issue say what they mirror in their
// own reads.
// ============================================================

/** Make a project a copy of one in another issue tracker. From then on only the sync writes its issues. */
export const CreateProjectMirror = z.function()
  .args(z.object({ actorId: Id, projectId: Id, system: MirrorSystem, sourceUrl: UrlString, syncUserId: Id }))
  .returns(z.promise(ProjectMirror));

/** What a project mirrors; null when it is an ordinary project. */
export const GetProjectMirror = z.function()
  .args(z.object({ actorId: Id, projectId: Id }))
  .returns(z.promise(ProjectMirror.nullable()));

/** Say which issue over there an issue here stands for, or correct what was said. */
export const PutExternalIssue = z.function()
  .args(z.object({ actorId: Id, mirrorId: Id, issueId: Id, externalId: z.string().min(1).max(500), externalKey: z.string().min(1).max(100), externalUrl: UrlString }))
  .returns(z.promise(ExternalIssue));

export const ListExternalIssues = z.function()
  .args(z.object({ actorId: Id, mirrorId: Id, pagination: PaginationParams }))
  .returns(z.promise(PaginatedResult(ExternalIssue)));

/** Say which comment over there a comment here stands for. */
export const PutExternalComment = z.function()
  .args(z.object({ actorId: Id, mirrorId: Id, commentId: Id, externalId: z.string().min(1).max(500), externalUrl: UrlString }))
  .returns(z.promise(ExternalComment));

/** The mirrored comments of one issue. */
export const ListExternalComments = z.function()
  .args(z.object({ actorId: Id, mirrorId: Id, issueId: Id, pagination: PaginationParams }))
  .returns(z.promise(PaginatedResult(ExternalComment)));

/** Say which user here someone over there is, or change who. */
export const PutExternalUser = z.function()
  .args(z.object({ actorId: Id, mirrorId: Id, externalLogin: z.string().min(1).max(200), userId: Id }))
  .returns(z.promise(ExternalUser));

export const ListExternalUsers = z.function()
  .args(z.object({ actorId: Id, mirrorId: Id, pagination: PaginationParams }))
  .returns(z.promise(PaginatedResult(ExternalUser)));

/** Say which label or milestone over there one here stands for. */
export const PutExternalRef = z.function()
  .args(z.object({ actorId: Id, mirrorId: Id, kind: ExternalKind, targetId: Id, externalId: z.string().min(1).max(500) }))
  .returns(z.promise(ExternalRef));

/** The mirrored labels or milestones of a mirror. */
export const ListExternalRefs = z.function()
  .args(z.object({ actorId: Id, mirrorId: Id, kind: ExternalKind, pagination: PaginationParams }))
  .returns(z.promise(PaginatedResult(ExternalRef)));

/** Record that a run of the sync ended, and how. */
export const RecordSyncRun = z.function()
  .args(z.object({
    actorId: Id,
    mirrorId: Id,
    outcome: SyncOutcome,
    cursor: z.string().max(1000).optional(),
    report: z.record(z.number().int()),
    error: z.string().max(2000).optional(),
  }))
  .returns(z.promise(SyncRun));

/** The runs of a mirrored project's sync, latest first. */
export const ListSyncRuns = z.function()
  .args(z.object({ actorId: Id, projectId: Id, outcome: SyncOutcome.optional(), pagination: PaginationParams }))
  .returns(z.promise(PaginatedResult(SyncRun)));
