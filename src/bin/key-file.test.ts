import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqlBehaviors } from "../impl/index.js";
import { createTestDb } from "../impl/test-db.js";
import { ensureBootstrapped } from "../impl/bootstrap.js";
import { readKeyFile } from "../http/bridge.js";
import { issueKeyFile, revokeKeyFile } from "./key-file.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

async function setup() {
  const db = await createTestDb();
  const b = createSqlBehaviors(db);
  const s = (await ensureBootstrapped(b))!;
  const dir = mkdtempSync(join(tmpdir(), "stamm-key-"));
  dirs.push(dir);
  const keys = async (userId: string) => (await b.listUserKeys({ actorId: s.adminId, userId })).items;
  return { db, b, s, dir, path: join(dir, "key.json"), keys };
}

describe("a key file", () => {
  it("gets a fresh key, readable by its owner only, with the scope asked for", async () => {
    const { b, s, path, keys } = await setup();
    const scope = { projectIds: [s.projectId], readOnly: true };
    const { keyId, revoked } = await issueKeyFile(b, { actorId: s.adminId, userId: s.memberId, scope, path });
    expect(revoked).toBeUndefined();
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readKeyFile(path)).toMatchObject({ userId: s.memberId, keyId });
    expect(await keys(s.memberId)).toEqual([expect.objectContaining({ keyId, scope })]);
  });

  it("takes a new key in place of its user's old one, which is revoked", async () => {
    const { b, s, dir, path, keys } = await setup();
    const first = await issueKeyFile(b, { actorId: s.adminId, userId: s.memberId, scope: {}, path });
    const second = await issueKeyFile(b, { actorId: s.adminId, userId: s.memberId, scope: { readOnly: true }, path });
    expect(second.revoked).toBe(first.keyId);
    expect(readKeyFile(path).keyId).toBe(second.keyId);
    const held = await keys(s.memberId);
    expect(held.find((k) => k.keyId === first.keyId)?.revokedAt).toBeDefined();
    expect(held.find((k) => k.keyId === second.keyId)?.revokedAt).toBeUndefined();
    expect(readdirSync(dir)).toEqual(["key.json"]);
  });

  it("is left alone when it holds someone else's key, and nothing is issued", async () => {
    const { b, s, path, keys } = await setup();
    const theirs = await issueKeyFile(b, { actorId: s.adminId, userId: s.adminId, scope: {}, path });
    await expect(issueKeyFile(b, { actorId: s.adminId, userId: s.memberId, scope: {}, path })).rejects.toThrow(/another user/);
    expect(readKeyFile(path).keyId).toBe(theirs.keyId);
    expect(await keys(s.memberId)).toEqual([]);
  });

  it("is removed when its key is revoked", async () => {
    const { b, s, path, keys } = await setup();
    const { keyId } = await issueKeyFile(b, { actorId: s.adminId, userId: s.memberId, scope: {}, path });
    expect(await revokeKeyFile(b, { actorId: s.adminId, path })).toEqual({ revoked: keyId });
    expect(existsSync(path)).toBe(false);
    expect((await keys(s.memberId))[0]?.revokedAt).toBeDefined();
  });

  it("is only the admin's to fill", async () => {
    const { b, s, path, keys } = await setup();
    await expect(issueKeyFile(b, { actorId: s.memberId, userId: s.memberId, scope: {}, path })).rejects.toThrow(/global admin/);
    expect(existsSync(path)).toBe(false);
    expect(await keys(s.memberId)).toEqual([]);
  });
});
