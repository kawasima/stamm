import { existsSync, renameSync, rmSync } from "node:fs";
import type { Behaviors } from "../mcp/behaviors.js";
import type { KeyScope } from "../schema/index.js";
import { NotFoundError } from "../impl/errors.js";
import { readKeyFile } from "../http/bridge.js";
import { writeSecretFile } from "./seed-keys.js";

/**
 * A key file holds one user's signing key, as the bridge reads it. The private
 * half goes only into the file, never to the screen or the caller.
 */

/** Revoke `keyId`; one that is revoked already is fine. */
async function revoke(b: Behaviors, actorId: string, userId: string, keyId: string): Promise<void> {
  await b.revokeUserKey({ actorId, userId, keyId }).catch((err: unknown) => {
    if (!(err instanceof NotFoundError)) throw err;
  });
}

/**
 * Put a fresh key for `userId` in `path`. A key of the same user already there is
 * revoked once the new one has taken its place; a key of someone else is left
 * alone, and nothing is issued.
 */
export async function issueKeyFile(
  b: Behaviors,
  args: { actorId: string; userId: string; scope: KeyScope; path: string },
): Promise<{ keyId: string; revoked?: string }> {
  const { actorId, userId, scope, path } = args;
  const old = existsSync(path) ? readKeyFile(path) : undefined;
  if (old && old.userId !== userId) throw new Error(`${path} holds a key of another user (${old.userId})`);
  const k = await b.issueUserKey({ actorId, userId, scope });
  // Written beside the file and renamed over it, so a reader sees the old key or the new one, never half of either.
  const next = `${path}.${k.keyId}`;
  try {
    writeSecretFile(next, JSON.stringify({ userId, keyId: k.keyId, privateKey: k.privateKey, scope: k.scope }));
    renameSync(next, path);
  } catch (err) {
    rmSync(next, { force: true });
    await revoke(b, actorId, userId, k.keyId);
    throw err;
  }
  if (!old) return { keyId: k.keyId };
  await revoke(b, actorId, userId, old.keyId);
  return { keyId: k.keyId, revoked: old.keyId };
}

/** Revoke the key in `path` and remove the file. */
export async function revokeKeyFile(b: Behaviors, args: { actorId: string; path: string }): Promise<{ revoked: string }> {
  const key = readKeyFile(args.path);
  await revoke(b, args.actorId, key.userId, key.keyId);
  rmSync(args.path);
  return { revoked: key.keyId };
}
