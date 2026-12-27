import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createStammServer } from "../mcp/server.js";
import { buildInstructions } from "../mcp/instructions.js";
import type { Behaviors } from "../mcp/behaviors.js";
import type { Ctx } from "../impl/ctx.js";
import { UnauthorizedError } from "../impl/errors.js";
import type { KeyScope } from "../schema/index.js";
import { authenticate, claimedKeyId, type AuthConfig } from "./auth.js";
import { CallLimiter, FailureLimiter, RateLimitedError } from "./rate-limit.js";

export interface RateLimitOptions {
  /** Calls per minute for each key (default 600). A key may spend a third of it at once. */
  callsPerMinute?: number;
  /** Failed authentications per minute for each client address (default 60). */
  failuresPerMinute?: number;
}

export interface HttpServerOptions {
  behaviors: Behaviors;
  /**
   * Build a behavior set whose permission layer enforces `scope`. Required to
   * serve scoped keys: without it a key carrying a scope is refused rather than
   * served with the unrestricted `behaviors`.
   */
  scopedBehaviors?: (scope: KeyScope) => Behaviors;
  /** Used by the auth layer to look up per-user public keys. */
  ctx: Ctx;
  /** Path the MCP endpoint is served on (default "/mcp"). */
  path?: string;
  authConfig?: AuthConfig;
  /** Max request body size in bytes (default 1 MiB). Larger bodies get 413. */
  maxBodyBytes?: number;
  /**
   * Limits on calls per key and on failed authentications per address (see
   * rate-limit.ts). Pass `false` to disable both, e.g. when a proxy in front
   * enforces them.
   */
  rateLimit?: RateLimitOptions | false;
  /** The current time in milliseconds, for the limits and for when a stream of events ends. */
  now?: () => number;
  /** Path the stream of changes is served on (default "/events"); see {@link serveEvents}. */
  eventsPath?: string;
  /** How often a stream of changes looks for new ones, in milliseconds (default 1000). */
  eventsPollMs?: number;
  /** How long a stream may stay silent before a comment keeps it open, in milliseconds (default 15000). */
  eventsKeepAliveMs?: number;
  /** Streams of changes one key may hold open at once (default 5); each reads the database once a poll. */
  eventsPerKey?: number;
}

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
/** The most calls one request may carry, limits or not: the MCP SDK refuses more. */
const MAX_BATCH = 100;
const DEFAULT_CALLS_PER_MINUTE = 600;
const DEFAULT_FAILURES_PER_MINUTE = 60;
/** Slowloris guards: cap how long headers and a whole request may take. */
const HEADERS_TIMEOUT_MS = 20_000;
const REQUEST_TIMEOUT_MS = 30_000;

/** Thrown by readJson when the body exceeds the cap; mapped to HTTP 413. */
class PayloadTooLargeError extends Error {}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(text);
}

async function readJson(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    total += buf.length;
    if (total > maxBytes) throw new PayloadTooLargeError(`request body exceeds ${maxBytes} bytes`);
    chunks.push(buf);
  }
  if (chunks.length === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** Sleep for `ms`, or less if `res` closes first. */
const pause = (res: ServerResponse, ms: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(done, Math.max(0, ms));
    res.once("close", done);
    function done() {
      clearTimeout(timer);
      res.off("close", done);
      resolve();
    }
  });

/**
 * What the caller may read of what is recorded, as server-sent events (ADR-0013).
 * It starts after the `Last-Event-ID` header or the `after` query parameter, or
 * from now without either; each event's id is the cursor to resume after it, so
 * a client that reconnects misses nothing. The stream ends when the token does
 * (event `expired`): reconnecting with a fresh token is how a revoked key or a
 * lost permission takes effect.
 */
async function serveEvents(
  req: IncomingMessage, res: ServerResponse, url: URL, b: Behaviors, actorId: string, expiresAt: number,
  o: { now: () => number; pollMs: number; keepAliveMs: number },
): Promise<void> {
  const header = req.headers["last-event-id"];
  const asked = (typeof header === "string" && header !== "" ? header : undefined) ?? url.searchParams.get("after") ?? undefined;
  if (asked !== undefined && !/^\d{1,20}$/.test(asked)) return sendJson(res, 400, { error: "a cursor is a number" });
  let cursor = asked ?? (await b.listNewActivity({ actorId })).cursor;
  let closed = false;
  res.once("close", () => { closed = true; });
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.write(`retry: 1000\nid: ${cursor}\nevent: ready\ndata: ${JSON.stringify({ cursor })}\n\n`);
  let quietSince = o.now();
  try {
    while (!closed) {
      if (o.now() >= expiresAt) {
        res.write("event: expired\ndata: {}\n\n");
        break;
      }
      const page = await b.listNewActivity({ actorId, after: cursor, limit: 100 });
      for (const { cursor: at, entry } of page.items) res.write(`id: ${at}\nevent: activity\ndata: ${JSON.stringify(entry)}\n\n`);
      // Past what the caller may not read too, so a reconnect does not look through it again.
      if (page.items.length === 0 && page.cursor !== cursor) res.write(`id: ${page.cursor}\n\n`);
      if (page.items.length > 0 || page.cursor !== cursor) quietSince = o.now();
      const full = page.items.length === 100;
      cursor = page.cursor;
      if (full) continue;
      if (o.now() - quietSince >= o.keepAliveMs) {
        res.write(": still here\n\n");
        quietSince = o.now();
      }
      await pause(res, Math.min(o.pollMs, expiresAt - o.now()));
    }
  } catch (err) {
    console.error("[stamm-http] events:", (err as Error).message);
  }
  res.end();
}

/**
 * Remote HTTP transport for the MCP server. Stateless: every request is
 * authenticated fresh, then a per-actor McpServer + transport are built, used
 * for that single request, and torn down. Because actorId is pinned at server
 * construction, the authenticated identity can never outlive one request — a
 * session can't be reused by a different user.
 *
 * CORS is NOT set (MCP clients are not browsers). To call this from a browser,
 * add Access-Control-Allow-Origin/-Headers (Authorization, Content-Type,
 * Mcp-Session-Id) and answer OPTIONS preflight here.
 */
export function createHttpServer(opts: HttpServerOptions): Server {
  const path = opts.path ?? "/mcp";
  const eventsPath = opts.eventsPath ?? "/events";
  const events = { pollMs: opts.eventsPollMs ?? 1000, keepAliveMs: opts.eventsKeepAliveMs ?? 15_000 };
  const eventsPerKey = opts.eventsPerKey ?? 5;
  /** Open streams, by key. */
  const streams = new Map<string, number>();
  const maxBodyBytes = opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const now = opts.now ?? Date.now;
  const limits = opts.rateLimit === false ? undefined : {
    calls: new CallLimiter(opts.rateLimit?.callsPerMinute ?? DEFAULT_CALLS_PER_MINUTE),
    failures: new FailureLimiter(opts.rateLimit?.failuresPerMinute ?? DEFAULT_FAILURES_PER_MINUTE),
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (url.pathname !== path && url.pathname !== eventsPath) return sendJson(res, 404, { error: "not found" });

        const authorization = req.headers.authorization;
        const verify = () => authenticate(opts.ctx, authorization, opts.authConfig);
        const { actorId, keyId, scope, expiresAt } = limits
          ? await limits.failures.guard(req.socket.remoteAddress ?? "unknown", claimedKeyId(authorization), now, verify)
          : await verify();
        // The request itself is one call; a batch is charged for the rest once read.
        limits?.calls.spend(keyId, 1, now());

        const restricted = scope.readOnly === true || scope.projectIds !== undefined;
        if (restricted && !opts.scopedBehaviors) {
          console.error("[stamm-http] a scoped key was presented but no scopedBehaviors is configured; refusing");
          return sendJson(res, 500, { error: "internal error" });
        }

        if (url.pathname === eventsPath) {
          if (req.method !== "GET") return sendJson(res, 405, { error: "GET only" });
          const open = streams.get(keyId) ?? 0;
          if (open >= eventsPerKey) return sendJson(res, 429, { error: `a key may hold ${eventsPerKey} streams open at once` }, { "Retry-After": "5" });
          streams.set(keyId, open + 1);
          try {
            const served = restricted ? opts.scopedBehaviors!(scope) : opts.behaviors;
            return await serveEvents(req, res, url, served, actorId, expiresAt, { now, ...events });
          } finally {
            const left = (streams.get(keyId) ?? 1) - 1;
            if (left > 0) streams.set(keyId, left);
            else streams.delete(keyId);
          }
        }

        const parsedBody = req.method === "POST" ? await readJson(req, maxBodyBytes) : undefined;
        if (Array.isArray(parsedBody) && parsedBody.length > 1) {
          const most = Math.min(MAX_BATCH, limits?.calls.maxBatch ?? MAX_BATCH);
          if (parsedBody.length > most) throw new PayloadTooLargeError(`a batch may hold at most ${most} calls`);
          limits?.calls.spend(keyId, parsedBody.length - 1, now());
        }

        const served = restricted ? opts.scopedBehaviors!(scope) : opts.behaviors;
        const instructions = await buildInstructions(served, actorId);
        const server = createStammServer(served, { actorId, scope: restricted ? scope : undefined, ...(instructions ? { instructions } : {}) });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        res.on("close", () => {
          void transport.close();
          void server.close();
        });
        await server.connect(transport);

        await transport.handleRequest(req, res, parsedBody);
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          if (!res.headersSent) sendJson(res, 401, { error: err.message });
          return;
        }
        if (err instanceof RateLimitedError) {
          if (!res.headersSent) sendJson(res, 429, { error: err.message }, { "Retry-After": String(err.retryAfterSec) });
          return;
        }
        if (err instanceof PayloadTooLargeError) {
          if (!res.headersSent) sendJson(res, 413, { error: err.message });
          return;
        }
        console.error("[stamm-http] error:", err);
        if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
      }
    })();
  });

  // Slowloris guards: a client can't hold a connection open indefinitely.
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  return server;
}
