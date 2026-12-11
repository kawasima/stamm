import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import type { Database } from "./db/schema.js";
import type { KeyScope } from "../schema/index.js";

/**
 * Ambient context threaded through every behavior: the database handle plus
 * injectable `now()` and `genId()`. Injecting these (rather than calling
 * Date/uuid inline) keeps ids, cursors, and timestamps deterministic in tests.
 */
export interface Ctx {
  db: Kysely<Database>;
  now: () => string;
  genId: () => string;
  /**
   * Restriction carried by the key the caller authenticated with. Unset for
   * trusted in-process callers (stdio, tests, seeding). The permission layer
   * reads it, so every behavior built on this ctx honours it.
   */
  scope?: KeyScope;
  /** Write no notifications. For replaying history (imports), where nobody should be pinged. */
  silent?: boolean;
  /**
   * This caller is the sync: it may write into mirrored projects, which nobody
   * else can, and whoever it writes as acts as a global admin. Set only
   * in-process; no transport can ask for it.
   */
  sync?: boolean;
}

export interface CtxOptions {
  now?: () => string;
  genId?: () => string;
  scope?: KeyScope;
  silent?: boolean;
  sync?: boolean;
}

export function makeCtx(db: Kysely<Database>, opts: CtxOptions = {}): Ctx {
  return {
    db,
    now: opts.now ?? (() => new Date().toISOString()),
    genId: opts.genId ?? (() => randomUUID()),
    ...(opts.scope ? { scope: opts.scope } : {}),
    ...(opts.silent ? { silent: true } : {}),
    ...(opts.sync ? { sync: true } : {}),
  };
}
