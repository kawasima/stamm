import { sql } from "kysely";
import { ExternalComment, ExternalIssue, ExternalRef, ExternalUser, ProjectMirror, SyncRun } from "../../schema/index.js";
import type { Behaviors } from "../../mcp/behaviors.js";
import type { Ctx } from "../ctx.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors.js";
import { makeCodec } from "../db/codec.js";
import { listPage } from "../listing.js";
import { assertCanReadProject, canReadProject } from "../permissions.js";

type MirrorMethods =
  | "createProjectMirror" | "getProjectMirror"
  | "putExternalIssue" | "listExternalIssues" | "putExternalComment" | "listExternalComments"
  | "putExternalUser" | "listExternalUsers" | "putExternalRef" | "listExternalRefs" | "recordSyncRun" | "listSyncRuns";

/** Where each kind of ref is kept, and the column naming the thing here. */
const REFS = {
  label: { table: "external_labels", column: "label_id", things: "labels", entity: "Label" },
  milestone: { table: "external_milestones", column: "milestone_id", things: "milestones", entity: "Milestone" },
} as const;

export function mirrorBehaviors(ctx: Ctx): Pick<Behaviors, MirrorMethods> {
  const db = ctx.db;
  const adb = db as unknown as import("kysely").Kysely<any>;
  const mirrorCodec = makeCodec(ProjectMirror);
  const issueCodec = makeCodec(ExternalIssue);
  const commentCodec = makeCodec(ExternalComment);
  const userCodec = makeCodec(ExternalUser);
  const runCodec = makeCodec(SyncRun, { json: ["report"] });

  /** What a mirror stands for is written by the sync alone. */
  const assertSync = (): void => {
    if (!ctx.sync) throw new ForbiddenError("Only the sync writes what a project mirrors");
  };

  const loadMirror = async (mirrorId: string): Promise<ProjectMirror> => {
    const row = await db.selectFrom("project_mirrors").selectAll().where("id", "=", mirrorId).executeTakeFirst();
    if (!row) throw new NotFoundError("ProjectMirror", mirrorId);
    return mirrorCodec.decode(row);
  };
  /** The mirror, for someone who may read its project; otherwise it is missing. */
  const seenMirror = async (actorId: string, mirrorId: string): Promise<ProjectMirror> => {
    const mirror = await loadMirror(mirrorId);
    if (!(await canReadProject(ctx, mirror.projectId, actorId))) throw new NotFoundError("ProjectMirror", mirrorId);
    return mirror;
  };

  /** Insert the row, or replace the one `owner` already has. */
  const put = async <T extends { id: string }>(
    table: string, codec: { encode: (v: T) => Record<string, unknown>; decode: (r: Record<string, unknown>) => T },
    owner: Record<string, string>, make: (id: string) => T,
  ): Promise<T> => {
    let q = adb.selectFrom(table).select("id");
    for (const [column, value] of Object.entries(owner)) q = q.where(column, "=", value);
    const existing = await q.executeTakeFirst();
    const value = make((existing?.id as string | undefined) ?? ctx.genId());
    if (existing) await adb.updateTable(table).set(codec.encode(value)).where("id", "=", value.id).execute();
    else await adb.insertInto(table).values(codec.encode(value)).execute();
    return value;
  };

  return {
    createProjectMirror: async ({ projectId, system, sourceUrl, syncUserId }) => {
      assertSync();
      const project = await db.selectFrom("projects").select("id").where("id", "=", projectId).executeTakeFirst();
      if (!project) throw new NotFoundError("Project", projectId);
      if (await db.selectFrom("project_mirrors").select("id").where("project_id", "=", projectId).executeTakeFirst()) {
        throw new ConflictError(`Project ${projectId} is already a mirror`);
      }
      // What was written here by hand would be taken for a copy, or overwritten by one.
      if (await db.selectFrom("issues").select("id").where("project_id", "=", projectId).executeTakeFirst()) {
        throw new ConflictError(`Project ${projectId} already has issues of its own; mirror into a new project`);
      }
      const mirror = ProjectMirror.parse({ id: ctx.genId(), projectId, system, sourceUrl, syncUserId });
      await db.insertInto("project_mirrors").values(mirrorCodec.encode(mirror) as never).execute();
      return mirror;
    },

    getProjectMirror: async ({ actorId, projectId }) => {
      await assertCanReadProject(ctx, projectId, actorId);
      const row = await db.selectFrom("project_mirrors").selectAll().where("project_id", "=", projectId).executeTakeFirst();
      return row ? mirrorCodec.decode(row) : null;
    },

    putExternalIssue: async ({ mirrorId, issueId, externalId, externalKey, externalUrl }) => {
      assertSync();
      const mirror = await loadMirror(mirrorId);
      const issue = await db.selectFrom("issues").select("project_id").where("id", "=", issueId).executeTakeFirst();
      if (!issue || issue.project_id !== mirror.projectId) throw new NotFoundError("Issue", issueId);
      return put("external_issues", issueCodec, { issue_id: issueId }, (id) => ExternalIssue.parse({ id, mirrorId, issueId, externalId, externalKey, externalUrl }));
    },

    listExternalIssues: async ({ actorId, mirrorId, pagination }) => {
      await seenMirror(actorId, mirrorId);
      const page = await listPage(db.selectFrom("external_issues").selectAll().where("mirror_id", "=", mirrorId), { name: "external issues", keys: [] }, "id", pagination);
      return { items: page.items.map((r) => issueCodec.decode(r)), nextCursor: page.nextCursor };
    },

    putExternalComment: async ({ mirrorId, commentId, externalId, externalUrl }) => {
      assertSync();
      const mirror = await loadMirror(mirrorId);
      const comment = await db.selectFrom("comments as c").innerJoin("issues as i", "i.id", "c.issue_id").select("i.project_id as projectId").where("c.id", "=", commentId).executeTakeFirst();
      if (!comment || comment.projectId !== mirror.projectId) throw new NotFoundError("Comment", commentId);
      return put("external_comments", commentCodec, { comment_id: commentId }, (id) => ExternalComment.parse({ id, mirrorId, commentId, externalId, externalUrl }));
    },

    listExternalComments: async ({ actorId, mirrorId, issueId, pagination }) => {
      await seenMirror(actorId, mirrorId);
      // Start from the issue's comments, which are few; the mirror's are all of the project's.
      const q = db.selectFrom("external_comments").innerJoin("comments", "comments.id", "external_comments.comment_id").selectAll("external_comments")
        .where("comments.issue_id", "=", issueId).where("external_comments.mirror_id", "=", mirrorId);
      const page = await listPage(q, { name: "external comments", keys: [] }, "external_comments.id", pagination);
      return { items: page.items.map((r) => commentCodec.decode(r)), nextCursor: page.nextCursor };
    },

    putExternalUser: async ({ mirrorId, externalLogin, userId }) => {
      assertSync();
      await loadMirror(mirrorId);
      return put("external_users", userCodec, { mirror_id: mirrorId, external_login: externalLogin }, (id) => ExternalUser.parse({ id, mirrorId, externalLogin, userId }));
    },

    listExternalUsers: async ({ actorId, mirrorId, pagination }) => {
      await seenMirror(actorId, mirrorId);
      const page = await listPage(db.selectFrom("external_users").selectAll().where("mirror_id", "=", mirrorId), { name: "external users", keys: [] }, "id", pagination);
      return { items: page.items.map((r) => userCodec.decode(r)), nextCursor: page.nextCursor };
    },

    putExternalRef: async ({ mirrorId, kind, targetId, externalId }) => {
      assertSync();
      const mirror = await loadMirror(mirrorId);
      const { table, column, things, entity } = REFS[kind];
      const thing = await adb.selectFrom(things).select("project_id").where("id", "=", targetId).executeTakeFirst();
      if (!thing || thing.project_id !== mirror.projectId) throw new NotFoundError(entity, targetId);
      const codec = { encode: (r: { id: string; mirrorId: string; targetId: string; externalId: string }) => ({ id: r.id, mirror_id: r.mirrorId, [column]: r.targetId, external_id: r.externalId }), decode: (r: Record<string, unknown>) => r as never };
      // What over there it stands for is one thing here at a time: a new copy takes the id from an old one.
      await adb.deleteFrom(table).where("mirror_id", "=", mirrorId).where("external_id", "=", externalId).where(column, "!=", targetId).execute();
      return put(table, codec, { [column]: targetId }, (id) => ExternalRef.parse({ id, mirrorId, kind, targetId, externalId }));
    },

    listExternalRefs: async ({ actorId, mirrorId, kind, pagination }) => {
      await seenMirror(actorId, mirrorId);
      const { table, column } = REFS[kind];
      const page = await listPage(adb.selectFrom(table).selectAll().where("mirror_id", "=", mirrorId), { name: `external ${kind}s`, keys: [] }, "id", pagination);
      return { items: page.items.map((r: Record<string, unknown>) => ExternalRef.parse({ id: r.id, mirrorId: r.mirror_id, kind, targetId: r[column], externalId: r.external_id })), nextCursor: page.nextCursor };
    },

    recordSyncRun: async ({ mirrorId, outcome, cursor, report, error }) => {
      assertSync();
      await loadMirror(mirrorId);
      const run = SyncRun.parse({ id: ctx.genId(), occurredAt: ctx.now(), mirrorId, outcome, cursor, report, error });
      await db.insertInto("sync_runs").values(runCodec.encode(run) as never).execute();
      return run;
    },

    listSyncRuns: async ({ actorId, projectId, outcome, pagination }) => {
      await assertCanReadProject(ctx, projectId, actorId);
      let q = db.selectFrom("sync_runs").selectAll("sync_runs")
        .where(({ exists, selectFrom }) => exists(selectFrom("project_mirrors").select("project_mirrors.id").whereRef("project_mirrors.id", "=", "sync_runs.mirror_id").where("project_mirrors.project_id", "=", projectId)));
      if (outcome) q = q.where("outcome", "=", outcome);
      const page = await listPage(q, { name: "sync runs", keys: [{ by: sql.ref("sync_runs.occurred_at"), dir: "desc" }] }, "sync_runs.id", pagination);
      return { items: page.items.map((r) => runCodec.decode(r)), nextCursor: page.nextCursor };
    },
  };
}
