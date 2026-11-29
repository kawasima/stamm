import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { inTransaction } from "../../tx.js";

/**
 * Projects filled by the former `stamm-import-github` become mirrors (0017, ADR-0012).
 *
 * That import kept which GitHub issue an issue stood for in a "GitHub URL" custom
 * field limited to the project, and which comment in the first line of the body.
 * Both are moved to where the sync looks for them, and the field is removed. Comment
 * bodies are left as they are: the sync writes the same first line.
 *
 * A first line is taken as a comment's origin only when it names a comment of that
 * issue's own GitHub issue, and only the earliest comment naming it: a copy of the
 * line pasted into another comment is that person's text, not a copy from GitHub.
 *
 * Who is who on GitHub was never stored, so it is given to the sync once more
 * (`--map`), which keeps it from then on.
 */
const FIELD = "GitHub URL";
const LOGIN = "github-import";
const ISSUE_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)$/;
const MARKER = /^> \[GitHub comment\]\((\S+?)\)/;
const COMMENT_URL = /^(.*)#issuecomment-(\d+)$/;

type Values = { fieldId: string; value: unknown }[];
const valuesOf = (raw: string | null): Values => (raw ? (JSON.parse(raw) as Values) : []);

// See 0014: Kysely does not wrap SQLite migrations in a transaction.
export const up = (db: Kysely<any>): Promise<void> => inTransaction(db, upgrade);
export const down = (db: Kysely<any>): Promise<void> => inTransaction(db, downgrade);

async function upgrade(db: Kysely<any>): Promise<void> {
  const importer = await db.selectFrom("users").select("id").where("login", "=", LOGIN).executeTakeFirst();
  if (!importer) return;
  for (const field of await db.selectFrom("custom_field_definitions").select("id").where("name", "=", FIELD).execute()) {
    const scope = await db.selectFrom("custom_field_projects").select("project_id").where("field_id", "=", field.id).execute();
    if (scope.length !== 1) continue;
    const projectId = scope[0]!.project_id as string;
    if (await db.selectFrom("project_mirrors").select("id").where("project_id", "=", projectId).executeTakeFirst()) continue;

    const issues = await db.selectFrom("issues").select(["id", "custom_fields"]).where("project_id", "=", projectId).orderBy("number").execute();
    const urlOf = new Map<string, string>();
    const taken = new Set<string>();
    const repos = new Set<string>();
    const refs: { issueId: string; repo: string; number: string; url: string }[] = [];
    for (const issue of issues) {
      const value = valuesOf(issue.custom_fields).find((v) => v.fieldId === field.id)?.value;
      const m = typeof value === "string" ? ISSUE_URL.exec(value) : null;
      if (!m || taken.has(m[2]!)) continue;
      taken.add(m[2]!);
      repos.add(m[1]!);
      urlOf.set(issue.id, value as string);
      refs.push({ issueId: issue.id, repo: m[1]!, number: m[2]!, url: value as string });
    }
    // Not what the import leaves behind: someone's own field of the same name.
    if (refs.length === 0 || repos.size !== 1) continue;

    const mirrorId = randomUUID();
    const [repo] = [...repos];
    await db.insertInto("project_mirrors").values({ id: mirrorId, project_id: projectId, system: "github", source_url: `https://github.com/${repo}`, sync_user_id: importer.id }).execute();
    for (const r of refs) {
      await db.insertInto("external_issues").values({ id: randomUUID(), mirror_id: mirrorId, issue_id: r.issueId, external_id: r.number, external_key: `${r.repo}#${r.number}`, external_url: r.url }).execute();
    }

    const comments = await db.selectFrom("comments").innerJoin("issues", "issues.id", "comments.issue_id")
      .select(["comments.id as id", "comments.issue_id as issueId", "comments.body as body"])
      .where("issues.project_id", "=", projectId).orderBy("comments.occurred_at").orderBy("comments.id").execute();
    const seen = new Set<string>();
    for (const c of comments) {
      const url = MARKER.exec(c.body as string)?.[1];
      const m = url ? COMMENT_URL.exec(url) : null;
      if (!m || m[1] !== urlOf.get(c.issueId) || seen.has(m[2]!)) continue;
      seen.add(m[2]!);
      await db.insertInto("external_comments").values({ id: randomUUID(), mirror_id: mirrorId, comment_id: c.id, external_id: m[2]!, external_url: url }).execute();
    }

    for (const issue of issues) {
      const values = valuesOf(issue.custom_fields);
      const kept = values.filter((v) => v.fieldId !== field.id);
      if (kept.length !== values.length) await db.updateTable("issues").set({ custom_fields: JSON.stringify(kept) }).where("id", "=", issue.id).execute();
    }
    await db.deleteFrom("custom_field_definitions").where("id", "=", field.id).execute();
  }
}

/** The field and its values come back; what the sync recorded since is dropped with the mirror. */
async function downgrade(db: Kysely<any>): Promise<void> {
  const mirrors = await db.selectFrom("project_mirrors").innerJoin("users", "users.id", "project_mirrors.sync_user_id")
    .select(["project_mirrors.id as id", "project_mirrors.project_id as projectId"])
    .where("project_mirrors.system", "=", "github").where("users.login", "=", LOGIN).execute();
  for (const mirror of mirrors) {
    const fieldId = randomUUID();
    await db.insertInto("custom_field_definitions").values({ id: fieldId, name: FIELD, field_type: "url", constraints: "{}" }).execute();
    await db.insertInto("custom_field_projects").values({ id: randomUUID(), field_id: fieldId, project_id: mirror.projectId, position: 0 }).execute();
    for (const ref of await db.selectFrom("external_issues").select(["issue_id", "external_url"]).where("mirror_id", "=", mirror.id).execute()) {
      const issue = await db.selectFrom("issues").select("custom_fields").where("id", "=", ref.issue_id).executeTakeFirstOrThrow();
      await db.updateTable("issues").set({ custom_fields: JSON.stringify([...valuesOf(issue.custom_fields), { fieldId, value: ref.external_url }]) }).where("id", "=", ref.issue_id).execute();
    }
    await db.deleteFrom("project_mirrors").where("id", "=", mirror.id).execute();
  }
}
