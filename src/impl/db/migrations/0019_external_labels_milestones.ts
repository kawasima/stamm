import type { Kysely } from "kysely";
import { inTransaction } from "../../tx.js";

/**
 * Which label and which milestone over there a label and a milestone of a mirrored
 * project copy (ADR-0012). Names change over there; what they are called by does not.
 */
export const up = (db: Kysely<any>): Promise<void> => inTransaction(db, upgrade);
export const down = (db: Kysely<any>): Promise<void> => inTransaction(db, downgrade);

const KINDS = [["external_labels", "label_id", "labels"], ["external_milestones", "milestone_id", "milestones"]] as const;

async function upgrade(db: Kysely<any>): Promise<void> {
  for (const [table, column, things] of KINDS) {
    await db.schema.createTable(table)
      .addColumn("id", "text", (c) => c.primaryKey())
      .addColumn("mirror_id", "text", (c) => c.notNull().references("project_mirrors.id").onDelete("cascade"))
      .addColumn(column, "text", (c) => c.notNull().unique().references(`${things}.id`).onDelete("cascade"))
      .addColumn("external_id", "text", (c) => c.notNull())
      .execute();
    await db.schema.createIndex(`${table}_unique`).on(table).columns(["mirror_id", "external_id"]).unique().execute();
  }
}

async function downgrade(db: Kysely<any>): Promise<void> {
  for (const [table] of KINDS) await db.schema.dropTable(table).execute();
}
