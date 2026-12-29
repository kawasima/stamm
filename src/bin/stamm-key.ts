#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createSqlBehaviors, makeSqlite, migrateToLatest } from "../impl/index.js";
import { issueKeyFile, revokeKeyFile } from "./key-file.js";
import { KeyScope } from "../schema/index.js";

/**
 * Issue, replace and revoke a user's signing key, keeping the private half in a
 * file (0600) that stamm-bridge reads. It is never printed.
 *
 *   STAMM_DB=stamm.db stamm-key issue --as <adminLogin> --user <login> --file <path>
 *     [--project <identifier>]...   the key sees only these projects
 *     [--read-only]                 the key only reads
 *     [--allow <permission>]...     of its user's permissions, the key uses only these
 *                                   (e.g. --allow issue.create --allow issue.update);
 *                                   --allow none leaves it none
 *   STAMM_DB=stamm.db stamm-key revoke --as <adminLogin> --file <path>
 *
 * `issue` into a file that holds the same user's key replaces it and revokes the
 * old one; a bridge reading the file uses the new key from its next request.
 * `revoke` revokes the key in the file and removes the file.
 */
async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      as: { type: "string" },
      user: { type: "string" },
      file: { type: "string" },
      project: { type: "string", multiple: true, default: [] },
      "read-only": { type: "boolean", default: false },
      allow: { type: "string", multiple: true },
    },
  });
  const [command] = positionals;
  if (command !== "issue" && command !== "revoke") throw new Error("usage: stamm-key issue|revoke --as <adminLogin> --file <path> ...");
  if (!values.as || !values.file) throw new Error("--as <adminLogin> and --file <path> are required");

  const db = makeSqlite(process.env.STAMM_DB ?? "stamm.db");
  try {
    await migrateToLatest(db);
    const b = createSqlBehaviors(db);
    const idOf = async (login: string): Promise<string> => {
      const row = await db.selectFrom("users").select("id").where("login", "=", login).executeTakeFirst();
      if (!row) throw new Error(`No user with login "${login}"`);
      return row.id;
    };
    const actorId = await idOf(values.as);
    if (command === "revoke") {
      const { revoked } = await revokeKeyFile(b, { actorId, path: values.file });
      console.log(`revoked ${revoked} and removed ${values.file}`);
      return;
    }
    if (!values.user) throw new Error("--user <login> is required");
    const userId = await idOf(values.user);
    const projectIds = await Promise.all(values.project.map(async (identifier) => {
      const project = await b.getProjectByIdentifier({ actorId, identifier });
      if (!project) throw new Error(`No project "${identifier}"`);
      return project.id;
    }));
    const permissions = values.allow?.flatMap((p) => p.split(",")).filter((p) => p && p !== "none");
    const scope = KeyScope.parse({ ...(projectIds.length ? { projectIds } : {}), ...(values["read-only"] ? { readOnly: true } : {}), ...(permissions ? { permissions } : {}) });
    const { keyId, revoked } = await issueKeyFile(b, { actorId, userId, scope, path: values.file });
    console.log(`wrote ${values.file} (key ${keyId}, scope ${JSON.stringify(scope)})${revoked ? `; revoked ${revoked}` : ""}`);
  } finally {
    await db.destroy();
  }
}

main().catch((err) => {
  console.error("[stamm-key]", err instanceof Error ? err.message : err);
  process.exit(1);
});
