import { describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import { makeSqlite } from "../dialects.js";
import { migrateToLatest, migratorFor } from "../migrate.js";

describe("0020 the order of recording", () => {
  it("puts what was recorded before in the order it happened, and counts on from there", async () => {
    const db = makeSqlite() as unknown as Kysely<any>;
    const { error } = await migratorFor(db).migrateTo("0019_external_labels_milestones");
    if (error) throw error;
    await db.insertInto("users").values({ id: "u", login: "u", email: "u@x.io", display_name: "U", language: "en", kind: "admin" }).execute();
    const entry = (id: string, at: string) => ({ id, project_id: "p", user_id: "u", action: "created", occurred_at: at, target_type: "issue", target_id: id });
    await db.insertInto("activity_entries").values([entry("b", "2026-01-02T00:00:00.000Z"), entry("a", "2026-01-01T00:00:00.000Z"), entry("c", "2026-01-03T00:00:00.000Z")]).execute();
    await migrateToLatest(db);
    const order = await db.selectFrom("activity_sequence").select(["seq", "activity_id"]).orderBy("seq").execute();
    expect(order.map((r) => r.activity_id)).toEqual(["a", "b", "c"]);
    await db.insertInto("activity_entries").values(entry("d", "2020-01-01T00:00:00.000Z")).execute();
    await db.insertInto("activity_sequence").values({ activity_id: "d" }).execute();
    const last = await db.selectFrom("activity_sequence").select("seq").where("activity_id", "=", "d").executeTakeFirstOrThrow();
    expect(last.seq).toBeGreaterThan(order.at(-1)!.seq);
    await db.destroy();
  });
});
