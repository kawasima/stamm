import type { Kysely } from "kysely";
import { inTransaction } from "../../tx.js";

/**
 * A project can be a one-way copy of one in another issue tracker (ADR-0012).
 * These tables say which project is one, which issue and comment there each
 * copy stands for, who is who, and how far each run of the sync has read.
 */
export const up = (db: Kysely<any>): Promise<void> => inTransaction(db, upgrade);
export const down = (db: Kysely<any>): Promise<void> => inTransaction(db, downgrade);

async function upgrade(db: Kysely<any>): Promise<void> {
  await db.schema.createTable("project_mirrors")
    .addColumn("id", "text", (c) => c.primaryKey())
    .addColumn("project_id", "text", (c) => c.notNull().unique().references("projects.id").onDelete("cascade"))
    .addColumn("system", "text", (c) => c.notNull())
    .addColumn("source_url", "text", (c) => c.notNull())
    .addColumn("sync_user_id", "text", (c) => c.notNull().references("users.id").onDelete("restrict"))
    .execute();

  await db.schema.createTable("external_issues")
    .addColumn("id", "text", (c) => c.primaryKey())
    .addColumn("mirror_id", "text", (c) => c.notNull().references("project_mirrors.id").onDelete("cascade"))
    .addColumn("issue_id", "text", (c) => c.notNull().unique().references("issues.id").onDelete("cascade"))
    .addColumn("external_id", "text", (c) => c.notNull())
    .addColumn("external_key", "text", (c) => c.notNull())
    .addColumn("external_url", "text", (c) => c.notNull())
    .execute();
  await db.schema.createIndex("external_issues_unique").on("external_issues").columns(["mirror_id", "external_id"]).unique().execute();

  await db.schema.createTable("external_comments")
    .addColumn("id", "text", (c) => c.primaryKey())
    .addColumn("mirror_id", "text", (c) => c.notNull().references("project_mirrors.id").onDelete("cascade"))
    .addColumn("comment_id", "text", (c) => c.notNull().unique().references("comments.id").onDelete("cascade"))
    .addColumn("external_id", "text", (c) => c.notNull())
    .addColumn("external_url", "text", (c) => c.notNull())
    .execute();
  await db.schema.createIndex("external_comments_unique").on("external_comments").columns(["mirror_id", "external_id"]).unique().execute();

  await db.schema.createTable("external_users")
    .addColumn("id", "text", (c) => c.primaryKey())
    .addColumn("mirror_id", "text", (c) => c.notNull().references("project_mirrors.id").onDelete("cascade"))
    .addColumn("external_login", "text", (c) => c.notNull())
    .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
    .execute();
  await db.schema.createIndex("external_users_unique").on("external_users").columns(["mirror_id", "external_login"]).unique().execute();

  await db.schema.createTable("sync_runs")
    .addColumn("id", "text", (c) => c.primaryKey())
    .addColumn("mirror_id", "text", (c) => c.notNull().references("project_mirrors.id").onDelete("cascade"))
    .addColumn("occurred_at", "text", (c) => c.notNull())
    .addColumn("outcome", "text", (c) => c.notNull())
    .addColumn("cursor", "text")
    .addColumn("report", "text", (c) => c.notNull())
    .addColumn("error", "text")
    .execute();
  await db.schema.createIndex("sync_runs_mirror_idx").on("sync_runs").columns(["mirror_id", "occurred_at"]).execute();
}

async function downgrade(db: Kysely<any>): Promise<void> {
  for (const table of ["sync_runs", "external_users", "external_comments", "external_issues", "project_mirrors"]) {
    await db.schema.dropTable(table).execute();
  }
}
