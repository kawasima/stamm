import { afterEach, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createSqlBehaviors, makeCtx } from "../impl/index.js";
import { createTestDb } from "../impl/test-db.js";
import { ensureBootstrapped, issueSeedKeys } from "../impl/bootstrap.js";
import { createHttpServer } from "./server.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBridge, keyFromFile } from "./bridge.js";
import { issueKeyFile } from "../bin/key-file.js";

const servers: Server[] = [];
const clients: Client[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => {})));
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
});

const listen = async (s: Server): Promise<number> => {
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  return (s.address() as AddressInfo).port;
};

async function setup() {
  const db = await createTestDb();
  const behaviors = createSqlBehaviors(db);
  const seed = await ensureBootstrapped(behaviors);
  if (!seed) throw new Error("expected a fresh seed");
  const keys = await issueSeedKeys(behaviors, seed);
  const upstreamPort = await listen(
    createHttpServer({ behaviors, ctx: makeCtx(db), scopedBehaviors: (scope) => createSqlBehaviors(db, { scope }) }),
  );
  return { db, behaviors, seed, keys, upstream: `http://127.0.0.1:${upstreamPort}/mcp` };
}

async function viaBridge(url: string): Promise<Client> {
  // No Authorization header: the bridge supplies it.
  const client = new Client({ name: "t", version: "0" });
  clients.push(client);
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  return client;
}

describe("createBridge", () => {
  it("lets a client with no credentials use stamm as the key's user", async () => {
    const { upstream, keys, seed } = await setup();
    const port = await listen(createBridge({ upstream, key: () => keys.adminKey as never }));
    const client = await viaBridge(`http://127.0.0.1:${port}/mcp`);
    const r = await client.callTool({ name: "user_key_list", arguments: { userId: seed.adminId } });
    expect(r.isError).toBeFalsy();
  });

  it("carries the key's scope through (a read-only key gets no write tools)", async () => {
    const { upstream, behaviors, seed } = await setup();
    const key = await behaviors.issueUserKey({ actorId: seed.adminId, userId: seed.memberId, scope: { readOnly: true } });
    const port = await listen(createBridge({ upstream, key: () => key as never }));
    const client = await viaBridge(`http://127.0.0.1:${port}/mcp`);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("issue_get");
    expect(names).not.toContain("issue_create");
  });

  it("signs a new token per request, so a long-running client never sees one expire", async () => {
    const { upstream, keys } = await setup();
    const seen: string[] = [];
    // The first request is signed a few seconds back, the next at the time it is: no waiting for a second to pass.
    let clock = Date.now() - 5000;
    const port = await listen(
      createBridge({
        upstream,
        key: () => keys.adminKey as never,
        now: () => clock,
        fetch: (async (u: never, init: RequestInit) => {
          seen.push((init.headers as Record<string, string>).authorization);
          return fetch(u, init);
        }) as typeof fetch,
      }),
    );
    const client = await viaBridge(`http://127.0.0.1:${port}/mcp`);
    await client.listTools();
    clock = Date.now();
    await client.listTools();
    // iat has one-second resolution, so compare the first and last token.
    const iat = (h: string) => JSON.parse(Buffer.from(h.split(".")[1], "base64url").toString()).iat as number;
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(iat(seen[seen.length - 1])).toBeGreaterThan(iat(seen[0]));
  });

  it("forwards the stream of changes beside the endpoint, with where the client left off", async () => {
    const { upstream, keys, behaviors, seed } = await setup();
    const asked: { url: string; lastEventId?: string }[] = [];
    const port = await listen(createBridge({
      upstream, key: () => keys.adminKey as never,
      fetch: (async (u: string, init: RequestInit) => {
        asked.push({ url: u, lastEventId: (init.headers as Record<string, string>)["last-event-id"] });
        return fetch(u, init);
      }) as typeof fetch,
    }));
    const start = (await behaviors.listNewActivity({ actorId: seed.adminId })).cursor;
    const made = await behaviors.createIssue({ actorId: seed.adminId, projectId: seed.projectId, issueTypeId: seed.issueTypeId, priorityId: seed.priorityId, subject: "streamed" });
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/events?x=1`, { headers: { "Last-Event-ID": start }, signal: ac.signal });
    let text = "";
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      text += Buffer.from(chunk).toString();
      if (text.includes("event: activity")) break;
    }
    ac.abort();
    expect(text).toContain(made.id);
    expect(asked[0]).toEqual({ url: upstream.replace(/mcp$/, "events?x=1"), lastEventId: start });
  });

  it("returns 502 when stamm is unreachable and never forwards without a signature", async () => {
    const { keys } = await setup();
    const port = await listen(createBridge({ upstream: "http://127.0.0.1:1/mcp", key: () => keys.adminKey as never }));
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(502);
  });

  it("surfaces upstream rejection of a revoked key as 401", async () => {
    const { upstream, behaviors, seed, keys } = await setup();
    await behaviors.revokeUserKey({ actorId: seed.adminId, userId: seed.adminId, keyId: keys.adminKey.keyId });
    const port = await listen(createBridge({ upstream, key: () => keys.adminKey as never }));
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
    expect(res.status).toBe(401);
  });

  it("passes on when to come back after a limit", async () => {
    const { db, behaviors, keys } = await setup();
    const limited = await listen(createHttpServer({ behaviors, ctx: makeCtx(db), rateLimit: { callsPerMinute: 1 } }));
    const port = await listen(createBridge({ upstream: `http://127.0.0.1:${limited}/mcp`, key: () => keys.adminKey as never }));
    const post = () => fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect((await post()).status).toBe(200);
    const refused = await post();
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("refuses callers outside the allowlist and serves those inside it", async () => {
    const { upstream, keys } = await setup();
    const denied = await listen(createBridge({ upstream, key: () => keys.adminKey as never, allowFrom: ["100.66.44.121"] }));
    const res = await fetch(`http://127.0.0.1:${denied}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(403);

    const allowed = await listen(createBridge({ upstream, key: () => keys.adminKey as never, allowFrom: ["127.0.0.1"] }));
    const client = await viaBridge(`http://127.0.0.1:${allowed}/mcp`);
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
  });

  it("signs with the key put in its file's place, from the next request", async () => {
    const { upstream, behaviors, seed } = await setup();
    const dir = mkdtempSync(join(tmpdir(), "stamm-bridge-"));
    try {
      const path = join(dir, "key.json");
      const issue = (readOnly: boolean) => issueKeyFile(behaviors, { actorId: seed.adminId, userId: seed.memberId, scope: { readOnly }, path });
      await issue(false);
      const port = await listen(createBridge({ upstream, key: keyFromFile(path) }));
      const post = () => fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      expect((await post()).status).toBe(200);
      const { revoked } = await issue(true);
      expect(revoked).toBeDefined();
      const res = await post();
      expect(res.status).toBe(200);
      expect(await res.text()).not.toContain('"issue_create"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
