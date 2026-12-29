# Stamm

[![CI](https://github.com/kawasima/stamm/actions/workflows/ci.yml/badge.svg)](https://github.com/kawasima/stamm/actions/workflows/ci.yml)
[![License: EPL 2.0](https://img.shields.io/badge/License-EPL_2.0-red.svg)](https://www.eclipse.org/legal/epl-2.0/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![MCP](https://img.shields.io/badge/MCP-Model_Context_Protocol-000000)](https://modelcontextprotocol.io)
[![Validated with Zod](https://img.shields.io/badge/validated_with-Zod-3E67B1)](https://zod.dev)

A headless project management system. There is no UI — stamm ships the **model**
and the **behavior** of issue tracking, and exposes them over the
[Model Context Protocol (MCP)](https://modelcontextprotocol.io) so that any
client (Claude Code, an editor, your own front end) can drive it. If you want a
UI, build the one you want on top of these tools — [docs/showcase-kanban.md](docs/showcase-kanban.md)
is a paste-into-Claude-Code prompt that builds a browser-direct Scrum kanban
board against a shared stamm server (verified end to end).

![stamm concept](docs/images/concept.png)

The domain model is written in [Zod](https://zod.dev) first, drawing on
[Redmine](https://www.redmine.org), [GitHub Issues](https://github.com/features/issues),
and [Nulab Backlog](https://backlog.com).

## Features

What the tools cover today (one MCP tool per operation unless noted):

- **Issues** — create / read / update / delete; fetch by id, by key (`PROJ-123`),
  or as a detail view hydrated with its satellites; rich search (filter, sort,
  paginate); subtasks; move between projects; watchers.
- **Issue attributes** — assignees, labels, category, milestone, iteration,
  parent, schedule (start / due), estimation, progress, and custom-field values,
  all set through one compound `issue_update`.
- **Workflow** — status transitions constrained by a per-project/type workflow,
  with "available transitions" and status-change history.
- **Change history** — append-only, typed histories for the metric-bearing
  changes: status, schedule (start / due dates), and estimation. These feed flow
  and predictability metrics; deleting an issue removes the issue but preserves
  its event history (the deletion is itself recorded on the timeline).
- **Issue relations** — relate / unrelate / list (blocks, relates-to, …). An issue
  that follows another (`precedes` / `follows`, with a delay in days) starts the day
  after the other ends: relating them, or moving the first later, pushes the second
  later, keeping how long it takes, and so on down the line. Nothing is pulled
  earlier, a loop is refused, and relating takes being able to change the issue
  that comes after.
- **Comments** — add / edit / delete / list, with visibility. `comment_list` takes one issue or an issue filter (as
  `issue_search` does), and narrows by author, time written and text in the body. `@login` mentions a project member
  (see Notifications).
- **Attachments** — attach / get / delete / list by reference (binary upload is
  not supported in v1).
- **Projects** — CRUD; archive / unarchive; visibility; parent / sub-projects;
  membership with roles.
- **Milestones** — CRUD; close / reopen / lock; progress.
- **Iterations** (sprints) — CRUD; progress.
- **Draft issues** — lightweight board items not yet promoted: CRUD, plus convert
  a draft into a real issue (the conversion is recorded on the timeline).
- **Issue templates** — reusable pre-fill content (title prefix, description,
  default priority / labels / assignees / custom fields): CRUD, plus instantiate
  into prepared `issue_create` arguments.
- **Saved views** — named filter + grouping + sort + columns + layout bundles,
  private or shared: CRUD, plus manual board-card ordering (reorder by
  before / after / position).
- **Time tracking** — log / read / update / delete entries; list; summary.
- **Notifications** — list; unread count; mark one or all read. A comment that
  contains `@login` sends that user one `issue.mentioned` notification, whose
  target is the comment, instead of the generic `issue.commented`. Only project
  members who can read the issue are notified; any other mention stays plain
  text. Editing a comment notifies only newly added mentions. Logins are unique
  (case-insensitively), and agents learn of mentions by polling
  `notification_list`, or by following changes (below). A project-limited key may use the
  notification tools; they show only its projects.
- **Activity feed** — the append-only timeline every mutation writes to; list it
  newest-first (filter by project, user, action, target, or time range) or fetch
  one entry by id. It is also the source of each entity's created / updated
  timestamps.
- **Following changes** — `activity_follow` gives what was recorded after a cursor,
  oldest first, with the cursor to resume from; stamm-http serves the same as
  server-sent events on `/events` (`Last-Event-ID` or `?after=` to resume; the
  stream ends with the token, so reconnect; a key may hold five streams open). Both show only what the key may read,
  in the order things were recorded, which takes in what the sync writes with past
  dates ([ADR-0013](docs/adr/0013-changes-are-followed-in-the-order-recorded.md)).
- **Configuration** (admin, via `admin_*`) — statuses, priorities, labels, issue
  types, categories, roles, users, user groups, custom field definitions;
  workflow transitions; default status per project/type.
- **Custom fields** — admin-defined field definitions (type, constraints,
  possible values, scope, required). Values set on an issue are validated against
  their definition at write time — Schema on Write, see
  [ADR-0003](docs/adr/0003-custom-fields-are-schema-on-write-eav.md).
- **Access control** — role-based permissions per project, with issue-visibility
  scoping (all vs own/assigned); account status (active / inactive); groups.
- **Authentication & transport** — local stdio (single pinned user) and remote
  HTTP with per-user EdDSA JWT auth; admin-managed signing keys (issue / revoke
  / list).

Wikis, automations, and webhooks are intentionally **out of scope** — see
[ADR-0002](docs/adr/0002-stamm-is-an-issue-tracking-system-of-record.md).

## Metrics

stamm exposes the primary observations metrics are built from (status, schedule,
and estimation change histories; the activity timeline; rich issue search) but
does not compute the metrics themselves — those are a consumer concern. The
reasoning is recorded in [ADR-0001](docs/adr/0001-metrics-are-a-consumer-concern.md),
and [docs/metrics-cookbook.md](docs/metrics-cookbook.md) shows how to derive
cycle time, throughput, due-date slippage, and more from the read tools (with a
runnable example in [`sim/metrics.mjs`](sim/metrics.mjs)). For a UI,
[docs/showcase-metrics.md](docs/showcase-metrics.md) is a paste-into-Claude-Code
prompt that builds a flow-metrics dashboard (CFD, cycle time, throughput,
slippage) computing everything client-side from those observations.

## Layers

```text
src/
  schema/    Zod schemas — the single source of truth for every entity and operation
  behavior/  Behavior contracts — the operations exposed over the domain (the interface)
  impl/      SQL-backed implementation (Kysely; runs on SQLite today, Postgres-portable)
  mcp/       MCP server that maps each behavior contract onto an MCP tool
  http/      Remote HTTP transport + per-user JWT (EdDSA) authentication
  bin/       Entry points — stdio (stamm-mcp) and remote HTTP (stamm-http)
```

Each behavior is a contract (input/output Zod schema) in `behavior/`, built on the
entity schemas in `schema/`, and a Kysely-backed implementation in `impl/domains/`.
The MCP layer in `mcp/catalog.ts` wires most behaviors 1:1 onto tools; config-resource
CRUD (status, priority, label, issue type, category, role, user, group, custom field)
is folded into the generic `admin_*` tools, and issue satellites (assignees, labels,
category, milestone, parent, iteration, schedule, estimation, progress) are folded
into the compound `issue_update` tool.

Every update reads its arguments the same way: a field left out stays as it is, a
field given `null` is taken away, and a field given a value takes it. Setting an
issue's milestone, parent, category or iteration to `null` takes it off.

## Getting started

Requires Node.js (built and tested on a recent LTS).

```sh
npm install
npm run build      # tsc -p tsconfig.build.json → dist/
npm test           # vitest
```

The first run against a fresh database bootstraps an admin user, a member, a
default project, and a default issue type / priority / status, so the server is
usable immediately.

## Quickstart — create and read an issue

Here is the whole loop end to end: spawn the stdio server, file one issue, read
it back. It uses the official [MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk)
client and talks to the same tools any client would. The runnable version is
[`sim/quickstart.mjs`](sim/quickstart.mjs) — after `npm run build`, run
`node sim/quickstart.mjs` (prints `created default-1: Login is broken`).

```js
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "node",
  args: ["dist/bin/stamm-mcp.js"],
  env: { ...process.env, STAMM_DB: "quickstart.db" },
});
const client = new Client({ name: "quickstart", version: "0" });
await client.connect(transport);

const call = async (name, args = {}) => {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) throw new Error(`${name}: ${JSON.stringify(res.content)}`);
  return res.structuredContent;
};

// The stdio transport pins you to the seeded member, so calls carry no actorId.
// Members can read configuration — resolve the seeded ids needed to file an issue.
const project = await call("project_get_by_identifier", { identifier: "default" });
const page = { pagination: { limit: 20 } };
const types = await call("admin_list", { params: { resource: "issue_type", ...page } });
const priorities = await call("admin_list", { params: { resource: "priority", ...page } });

const created = await call("issue_create", {
  projectId: project.id,
  issueTypeId: types.items[0].id,
  priorityId: priorities.items[0].id,
  subject: "Login is broken",
});
const issue = await call("issue_get", { issueId: created.id });
console.log(`created ${issue.key}-${issue.number}: ${issue.subject}`);

await client.close();
```

## Running the MCP server

stamm exposes the same tools over two transports. Run `npm run build` before
either — both run from `dist/`.

### Local (stdio) — single pinned user

For one local client (Claude Code on your machine, an editor):

```sh
npm run mcp        # node dist/bin/stamm-mcp.js
```

- `STAMM_DB` — path to the SQLite file (defaults to `./stamm.db`)
- `STAMM_ACTOR` — pinned user id to act as (defaults to the bootstrapped member)
- `STAMM_SCOPE` — optional JSON key scope, e.g. `{"readOnly":true,"projectIds":["<id>"]}`.
  It has the same meaning as an HTTP key's scope. stdio opens the SQLite file
  directly, so this guards against an agent touching the wrong project by mistake;
  it does not stop an agent that can read the file itself. Use HTTP when the agent
  must not have the database.

To register stamm with a local MCP host, point it at the built entry point. The
included `.mcp.json` does this for Claude Code:

```json
{
  "mcpServers": {
    "stamm": {
      "command": "node",
      "args": ["dist/bin/stamm-mcp.js"],
      "env": { "STAMM_DB": "stamm.db" }
    }
  }
}
```

### Remote (HTTP) — multiple users, per-user authentication

Run one shared stamm and let each team member point their own client at it.
Identity is per request: clients authenticate with a JWT, and the server pins
the operating user to the token's subject — clients never send (or can spoof) a
user id.

```sh
npm run http       # node dist/bin/stamm-http.js
```

- `STAMM_DB` — sqlite file (defaults to `./stamm.db`)
- `STAMM_HTTP_PORT` — listen port (default `3000`)
- `STAMM_HTTP_HOST` — listen host (default `127.0.0.1`)
- `STAMM_HTTP_PATH` — MCP endpoint path (default `/mcp`)
- `STAMM_JWT_ISS` / `STAMM_JWT_AUD` — optional expected `iss` / `aud` claims
- `STAMM_SEED_KEYS_FILE` — opt-in: on a fresh database, mint seed keys and dump their private halves once to this new `0600` file (an existing file is refused). Unset by default, so no seed key is minted and nothing is written to disk

> **Run it behind TLS.** The server speaks plain HTTP. Bearer tokens and the
> private keys returned by `user_key_issue` are secrets — terminate TLS at a
> reverse proxy (or keep `STAMM_HTTP_HOST` on loopback and proxy to it). Don't
> expose plain HTTP beyond localhost.

**Authentication.** Each user holds an Ed25519 keypair. The server stores only
the public key; the user keeps the private key and signs **short-lived** JWTs
with it (`alg: EdDSA`, `kid` = the key id, `sub` = their user id, and a required
`exp`). On every request the server looks up the subject's public key, verifies
the signature, enforces `exp` plus a max token age, and checks the account is
still active. Tokens without `exp`, beyond the max age, or for a
deleted/deactivated user are rejected. Always set `kid` so the lookup hits one
key directly.

A fresh database bootstraps an admin and a member. Secure by default, no
signing key is minted for them and nothing is written to disk. Set
`STAMM_SEED_KEYS_FILE` to mint a key for each and dump the private keys once to
a new `0600` file (then distribute and delete it); if that file cannot be
written, the keys are revoked. Without it, mint a usable admin key locally over
stdio against the same database (`STAMM_DB=<db> STAMM_ACTOR=<adminId> npm run mcp`,
then call `user_key_issue`); the bootstrap log prints this command with the
admin id and database path filled in. To mint keys for more users, an admin calls the
`user_key_issue` tool (over either transport); the private key is returned
exactly once. On the machine that holds the database, `stamm-key` does the same
without the private key passing through anyone's screen or an agent's context:

```sh
# a key for muse that sees only two projects, in a 0600 file. Run it again to
# replace the key: the new one takes the file's place and the old one is revoked.
STAMM_DB=stamm.db node dist/bin/stamm-key.js issue --as admin --user muse --project stamm --project souther --file ./muse-key.json
# revoke the key in the file and remove the file
STAMM_DB=stamm.db node dist/bin/stamm-key.js revoke --as admin --file ./muse-key.json
```

A key can be issued with a `scope` to hand to an autonomous agent: `{ "readOnly": true }`
limits it to read tools, and `{ "projectIds": ["<id>", ...] }` confines it to those
projects. A scope only narrows the user's own rights. A read-only key can never write,
even for an admin user; a project-limited key never acts as a global admin, sees nothing
outside its projects, and may use only the tools whose `reach` is `project` in
`src/mcp/catalog.ts` (the others are not even listed). With `admin_list` / `admin_get` such a
key reads the shared vocabulary (statuses, priorities, issue types), its projects' labels,
categories and custom fields, and the users who are members of its projects. The stdio
transport takes the same scope from `STAMM_SCOPE` and is unscoped without it.

`{ "permissions": ["issue.create", "issue.update", "comment.create"] }` lets the key use
only those of its user's permissions (`stamm-key issue --allow issue.create --allow …`).
An agent that reads text anyone can write, such as a mirrored public repository's issues,
can be told what to do by that text; leaving `issue.delete` and `comment.delete` out of its
key keeps what it is told within what can be undone. Writes no permission names, such as
watching or reading one's notifications, stay open, and such a key never acts as a global
admin ([ADR-0014](docs/adr/0014-a-key-names-the-permissions-it-may-use.md)).

Sign a request token from an issued private JWK (using [jose](https://github.com/panva/jose)):

```js
import { importJWK, SignJWT } from "jose";

const key = await importJWK(privateJwk, "EdDSA");
const token = await new SignJWT({})
  .setProtectedHeader({ alg: "EdDSA", kid })
  .setSubject(userId)
  .setIssuedAt()
  .setExpirationTime("5m")
  .sign(key);
```

Then send it as a bearer token on the MCP endpoint:

```sh
curl -H "Authorization: Bearer $TOKEN" \
     -H "Content-Type: application/json" \
     -H "Accept: application/json, text/event-stream" \
     -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"my-client","version":"0"}}}' \
     http://127.0.0.1:3000/mcp
```

MCP clients that support a remote (Streamable HTTP) server can connect by URL
with the same `Authorization` header. Requests without a valid token get `401`.

Each key may make 600 calls per minute, 200 of them at once (a batch, at most 100
calls whatever the limits, counts as the calls it holds). Failed authentications are limited to 60 per minute for each client
address; a key that has recently succeeded from that address is not affected by
others' failures there. A refused request gets `429` with `Retry-After`. Set
`STAMM_CALLS_PER_MINUTE` and `STAMM_AUTH_FAILURES_PER_MINUTE` to change them, or
`STAMM_RATE_LIMIT=off` when a proxy in front enforces limits. They are kept in
process, so several servers each have their own.

### Clients that can't sign tokens — the bridge

Tokens live at most 15 minutes, so a client that can only send a static
`Authorization` header, or one that must not hold a private key at all, needs
something to sign for it. `stamm-bridge` holds the key, signs a fresh token for
every request and forwards it to stamm-http:

```sh
# a key file written by stamm-key
STAMM_URL=http://127.0.0.1:3000/mcp STAMM_KEY_FILE=./agent-key.json node dist/bin/stamm-bridge.js
```

The bridge reads the key file again when it changes, so a key replaced with
`stamm-key issue` is used from the next request without a restart.

The client then connects to `http://127.0.0.1:8787/mcp` with no headers
(`STAMM_BRIDGE_PORT` changes the port). `http://127.0.0.1:8787/events` is the stream
of changes, forwarded the same way.

The bridge does not authenticate its callers: anyone who can reach it acts with
the key's rights. By default it listens on loopback only. To serve a client on
another machine without handing it the key, run the bridge next to stamm on a
private network whose source addresses are authenticated (Tailscale, for
example) and name the allowed callers:

```sh
STAMM_BRIDGE_HOST=<this machine's tailnet IP> STAMM_BRIDGE_ALLOW=<client's tailnet IP> \
STAMM_URL=http://127.0.0.1:3000/mcp STAMM_KEY_FILE=./agent-key.json node dist/bin/stamm-bridge.js
```

A non-loopback `STAMM_BRIDGE_HOST` without `STAMM_BRIDGE_ALLOW` is refused at
startup. Issue the key with a scope, and keep stamm-http itself on loopback.

### Code of Conduct

A project can carry a Code of Conduct as free text (`project_update` with `codeOfConduct`, global admin only; `null` or an empty string removes it). stamm only stores and delivers it. It does not judge the content or whether a comment follows it.

On connect, the server sends the Code of Conduct of the projects the key can see as MCP `instructions`, which the client adds to the agent's context. A key limited to a few projects gets those texts in full; with more than three, only the list of projects, and the agent reads each with `project_get`. The `comment_add` and `issue_create` descriptions also tell the agent to read it before writing. Whether a client puts `instructions` into the agent's context depends on the client.

### Mirroring another issue tracker

```sh
STAMM_DB=stamm.db npx stamm-sync --source github:owner/name --project my-project --dry-run
```

One-way sync of another tracker's issues and comments into a project of its own, which becomes a **mirror**: read-only in stamm, changed in the other system ([ADR-0012](docs/adr/0012-mirrors-are-read-only-and-sync-runs-outside.md)). Run it again, by hand or from cron, to bring over what changed since the last run that succeeded; `--full` reads everything again. stamm does not schedule it and does not store the other system's credentials.

- **Read-only.** Nobody but the sync can write an issue, a comment or anything else that hangs off an issue in a mirror, a global admin included. The refusal names the other system, to everyone who can read the project. Labels, categories, milestones, iterations, templates, drafts and the workflow are the other system's too. What stays writable is the project's own settings (name, archiving, visibility, parent, members), each reader's own views, board positions and notifications, taking oneself off an issue's watchers, and what belongs to the workspace rather than the project (statuses, priorities, issue types, roles, users, custom fields).
- **Told to readers.** `project_get` carries `mirror` (system, source URL, last sync), an issue carries `external` (its key and URL over there), and `sync_run_list` lists the runs. A generated client can hide its edit controls and show how fresh the copy is.
- **Faithful times.** Creation, comments and changes of status are written at the time they happened over there, in order, and no notifications are sent.
- **Authors.** Texts are written by a sync user that names the original author. `--map theirLogin=stammLogin` (repeatable) writes a person's texts as their stamm user instead; a mapping is kept with the mirror once given. Logins are never matched implicitly. Texts the sync user wrote before a mapping was given keep naming their author.
- **Repeatable.** A run creates only what is new and updates what differs; the other system wins. No issue or comment is deleted; a label or milestone gone over there goes here too. Labels and milestones are known by their id over there, so a rename renames the copy. Something stamm cannot hold is listed under `skipped` and the rest is written. `--dry-run` does the whole run and rolls it back, so its report is what a real run would do.

The only connector so far is `github` (issues, not pull requests; read through the `gh` CLI, which must be logged in). A connector reads its system and translates into a tracker-neutral form (`src/sync/model.ts`) that also has room for named statuses with their full history, trackers and priorities, as Redmine and Backlog have; writing into stamm is shared (`src/sync/apply.ts`).

## Scripts

| Command | Description |
| --- | --- |
| `npm run build` | Compile to `dist/` |
| `npm run check` | Type-check without emitting |
| `npm test` | Run the test suite once |
| `npm run test:watch` | Run tests in watch mode |
| `npm run mcp` | Start the MCP server over stdio (single pinned user) |
| `npm run http` | Start the MCP server over HTTP (per-user JWT auth) |

## License

[Eclipse Public License 2.0](LICENSE) (EPL-2.0).
