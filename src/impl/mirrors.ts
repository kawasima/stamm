import type { ExternalInfo, MirrorInfo } from "../schema/index.js";
import type { Ctx } from "./ctx.js";

/** What each of these projects mirrors; an ordinary project has no entry. */
export async function mirrorInfoOf(ctx: Ctx, projectIds: string[]): Promise<Map<string, MirrorInfo>> {
  const out = new Map<string, MirrorInfo>();
  if (projectIds.length === 0) return out;
  const mirrors = await ctx.db.selectFrom("project_mirrors").select(["id", "project_id", "system", "source_url"]).where("project_id", "in", projectIds).execute();
  if (mirrors.length === 0) return out;
  const last = await ctx.db.selectFrom("sync_runs").select(["mirror_id"]).select((eb) => eb.fn.max("occurred_at").as("at"))
    .where("mirror_id", "in", mirrors.map((m) => m.id)).where("outcome", "=", "succeeded").groupBy("mirror_id").execute();
  const lastAt = new Map(last.map((r) => [r.mirror_id, r.at]));
  for (const m of mirrors) {
    const at = lastAt.get(m.id);
    out.set(m.project_id, { system: m.system, sourceUrl: m.source_url, ...(at ? { lastSyncedAt: at } : {}) });
  }
  return out;
}

/** Where each of these issues comes from; an issue made here has no entry. */
export async function externalInfoOf(ctx: Ctx, issueIds: string[]): Promise<Map<string, ExternalInfo>> {
  const out = new Map<string, ExternalInfo>();
  if (issueIds.length === 0) return out;
  const rows = await ctx.db.selectFrom("external_issues as e").innerJoin("project_mirrors as m", "m.id", "e.mirror_id")
    .select(["e.issue_id as issueId", "m.system as system", "e.external_key as key", "e.external_url as url"]).where("e.issue_id", "in", issueIds).execute();
  for (const r of rows) out.set(r.issueId, { system: r.system, key: r.key, url: r.url });
  return out;
}

/** `value` with what it mirrors, when it mirrors something. */
export const withInfo = <T extends { id: string }, K extends string, I>(value: T, key: K, info: Map<string, I>): T & { [P in K]?: I } => {
  const found = info.get(value.id);
  return (found ? { ...value, [key]: found } : value) as T & { [P in K]?: I };
};
