import { readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { importJWK, SignJWT } from "jose";

/** The parts of an issued key the bridge needs (the JSON `user_key_issue` returned). */
export interface BridgeKey {
  userId: string;
  keyId: string;
  /** Private JWK (Ed25519). */
  privateKey: Record<string, unknown>;
}

/** Read a key file, as stamm-key writes it. */
export function readKeyFile(path: string): BridgeKey {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<BridgeKey>;
  if (!raw.userId || !raw.keyId || !raw.privateKey) throw new Error(`${path} must contain userId, keyId and privateKey`);
  return { userId: raw.userId, keyId: raw.keyId, privateKey: raw.privateKey };
}

/** The key in `path`, read again whenever the file changes, so a key put in its place is used from the next request. */
export function keyFromFile(path: string): () => BridgeKey {
  let held: { version: string; key: BridgeKey } | undefined;
  return () => {
    // A file put in its place by rename is a new inode; one written over keeps it but changes its time.
    const { ino, mtimeMs } = statSync(path);
    const version = `${ino}:${mtimeMs}`;
    if (held?.version !== version) held = { version, key: readKeyFile(path) };
    return held.key;
  };
}

export interface BridgeOptions {
  /** Full URL of the stamm MCP endpoint, e.g. http://host:3000/mcp */
  upstream: string;
  /** The key to sign with, asked for on every request. */
  key: () => BridgeKey;
  issuer?: string;
  audience?: string;
  /** Lifetime of each signed token in seconds (default 60). */
  tokenTtlSec?: number;
  /**
   * Source addresses allowed to use the bridge; anything else gets 403. Required
   * in practice whenever the bridge listens beyond loopback, because the bridge
   * itself does not authenticate callers: it holds the key on their behalf.
   */
  allowFrom?: string[];
  /** Max request body in bytes (default 1 MiB). */
  maxBodyBytes?: number;
  fetch?: typeof fetch;
  /** The time in milliseconds that tokens are signed at (default: the time it is). */
  now?: () => number;
}

const FORWARD_REQUEST_HEADERS = ["content-type", "accept", "mcp-protocol-version", "mcp-session-id", "last-event-id"];
const FORWARD_RESPONSE_HEADERS = ["retry-after", "content-type", "mcp-session-id", "cache-control"];

/**
 * A local MCP endpoint that signs a fresh short-lived JWT for every request and
 * forwards it to a remote stamm. It exists for MCP clients that can only send a
 * static `Authorization` header, which would expire within minutes.
 *
 * Whoever can reach this listener acts with the key's rights, so bind it to
 * loopback only (the bin does) and keep the key scoped.
 */
export function createBridge(opts: BridgeOptions): Server {
  const doFetch = opts.fetch ?? fetch;
  const ttl = opts.tokenTtlSec ?? 60;
  const maxBody = opts.maxBodyBytes ?? 1024 * 1024;
  const now = opts.now ?? Date.now;
  let imported: { keyId: string; key: ReturnType<typeof importJWK> } | undefined;

  const sign = async (): Promise<string> => {
    const key = opts.key();
    if (imported?.keyId !== key.keyId) imported = { keyId: key.keyId, key: importJWK(key.privateKey as never, "EdDSA") };
    let jwt = new SignJWT({})
      .setProtectedHeader({ alg: "EdDSA", kid: key.keyId })
      .setSubject(key.userId);
    const at = Math.floor(now() / 1000);
    jwt = jwt.setIssuedAt(at).setExpirationTime(at + ttl);
    if (opts.issuer) jwt = jwt.setIssuer(opts.issuer);
    if (opts.audience) jwt = jwt.setAudience(opts.audience);
    return jwt.sign(await imported.key);
  };

  const fail = (res: ServerResponse, status: number, message: string): void => {
    if (res.headersSent) return void res.end();
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: message }));
  };

  const allowed = opts.allowFrom ? new Set(opts.allowFrom) : undefined;

  return createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        if (allowed) {
          // An IPv4 peer can show up as ::ffff:a.b.c.d on a dual-stack socket.
          const peer = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
          if (!allowed.has(peer)) return fail(res, 403, "forbidden");
        }
        let body: Buffer | undefined;
        if (req.method !== "GET" && req.method !== "HEAD") {
          const chunks: Buffer[] = [];
          let total = 0;
          for await (const c of req) {
            total += (c as Buffer).length;
            if (total > maxBody) return fail(res, 413, "request body too large");
            chunks.push(c as Buffer);
          }
          body = Buffer.concat(chunks);
        }

        const headers: Record<string, string> = { authorization: `Bearer ${await sign()}` };
        for (const name of FORWARD_REQUEST_HEADERS) {
          const v = req.headers[name];
          if (typeof v === "string") headers[name] = v;
        }

        const ac = new AbortController();
        res.on("close", () => ac.abort());
        // The stream of changes sits beside the MCP endpoint upstream; everything else is the endpoint.
        const asked = new URL(req.url ?? "/", "http://bridge");
        const target = asked.pathname === "/events" ? `${new URL("events", opts.upstream).href}${asked.search}` : opts.upstream;
        const upstream = await doFetch(target, { method: req.method, headers, body: body ? new Uint8Array(body) : undefined, signal: ac.signal });

        const out: Record<string, string> = {};
        for (const name of FORWARD_RESPONSE_HEADERS) {
          const v = upstream.headers.get(name);
          if (v !== null) out[name] = v;
        }
        res.writeHead(upstream.status, out);
        if (!upstream.body) return void res.end();
        // Stream, so SSE responses reach the client as they arrive.
        for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) res.write(chunk);
        res.end();
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        console.error("[stamm-bridge] error:", (err as Error).message);
        fail(res, 502, "upstream unreachable");
      }
    })();
  });
}
