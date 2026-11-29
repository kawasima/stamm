#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createSqlBehaviors, makeSqlite, migrateToLatest } from "../impl/index.js";
import { runSync } from "../sync/apply.js";
import { githubConnector } from "../sync/connectors/github.js";
import type { Connector } from "../sync/model.js";

/**
 * One-way sync of another issue tracker's issues and comments into a mirrored
 * project, which is read-only here (ADR-0012). Run it again, by hand or from a
 * scheduler, to bring over what changed since.
 *
 *   STAMM_DB=stamm.db stamm-sync --source github:owner/name --project <identifier>
 *     [--map <theirLogin>=<stammLogin>]...  write that person's texts as a stamm user; kept with the mirror
 *     [--role <name>]                       role for the sync user and mapped users (default: Member)
 *     [--full]                              read everything, not only what changed since the last run
 *     [--dry-run]                           report what would be done, write nothing
 *
 * GitHub is read through the `gh` CLI, which must be logged in.
 */
const CONNECTORS: Record<string, () => Connector> = {
  github: () => githubConnector(),
};

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      source: { type: "string" },
      project: { type: "string" },
      map: { type: "string", multiple: true, default: [] },
      role: { type: "string" },
      full: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const [system, ...rest] = (values.source ?? "").split(":");
  const source = rest.join(":");
  const connector = system ? CONNECTORS[system] : undefined;
  if (!connector || !source) throw new Error(`--source <system>:<project> is required; systems: ${Object.keys(CONNECTORS).join(", ")}`);
  if (!values.project) throw new Error("--project <identifier> is required");
  const userMap: Record<string, string> = {};
  for (const m of values.map) {
    const [theirs, ours, ...more] = m.split("=");
    if (!theirs || !ours || more.length > 0) throw new Error(`--map expects theirLogin=stammLogin, got "${m}"`);
    userMap[theirs] = ours;
  }

  let clock: string | undefined;
  const db = makeSqlite(process.env.STAMM_DB ?? "stamm.db");
  try {
    await migrateToLatest(db);
    const behaviors = createSqlBehaviors(db, { now: () => clock ?? new Date().toISOString(), silent: true, sync: true });
    const result = await runSync(
      { behaviors, setClock: (t) => { clock = t; } },
      connector(),
      { source, project: values.project, userMap, roleName: values.role, full: values.full, dryRun: values["dry-run"] },
    );
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await db.destroy();
  }
}

main().catch((err) => {
  console.error("[stamm-sync]", err instanceof Error ? err.message : err);
  process.exit(1);
});
