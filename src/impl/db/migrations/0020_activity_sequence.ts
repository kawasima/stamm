import type { Kysely } from "kysely";
import { inTransaction } from "../../tx.js";

/**
 * The order activity was recorded in (ADR-0013). `occurred_at` is when a thing
 * happened, which the sync sets in the past; a follower of changes needs when it
 * was written down, as a number that only grows.
 */
export const up = (db: Kysely<any>): Promise<void> => inTransaction(db, upgrade);
export const down = (db: Kysely<any>): Promise<void> => inTransaction(db, downgrade);

async function upgrade(db: Kysely<any>): Promise<void> {
  // SQLite counts with an autoincrement rowid; Postgres with an identity column.
  const postgres = db.getExecutor().adapter.constructor.name === "PostgresAdapter";
  await db.schema.createTable("activity_sequence")
    .addColumn("seq", postgres ? "bigserial" : "integer", (c) => (postgres ? c.primaryKey() : c.primaryKey().autoIncrement()))
    .addColumn("activity_id", "text", (c) => c.notNull().unique().references("activity_entries.id").onDelete("cascade"))
    .execute();
  // What was recorded before is put in the order it happened.
  await db.insertInto("activity_sequence").columns(["activity_id"])
    .expression(db.selectFrom("activity_entries").select("id").orderBy("occurred_at").orderBy("id"))
    .execute();
}

async function downgrade(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable("activity_sequence").execute();
}
