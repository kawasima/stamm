# 13. Changes are followed in the order they were recorded, and served as a stream

- Status: Accepted
- Date: 2026-12-27

## Context

stamm has no UI of its own; whoever builds one, or an agent that acts on what
happens, has to learn what changed. Until now the only way was to poll
`activity_list` or `notification_list`, and the activity feed cannot be followed
reliably. It is ordered by `occurred_at`, when a thing happened, and the sync writes
what happened in another tracker at the time it happened there: a run today records
entries dated last year. A follower that remembers the last time it saw misses them.

[0002](0002-stamm-is-an-issue-tracking-system-of-record.md) put webhooks and
automation outside stamm: delivery, retries, ordering and back-pressure are not
stamm's to own.

## Decision

**Every activity entry gets a number for the order it was recorded in**
(`activity_sequence`, migration 0020), written in the same transaction as the entry.
Entries recorded before are numbered in the order they happened. The number is the
cursor: opaque to clients, and only moving forward.

**`listNewActivity` (tool `activity_follow`) reads what was recorded after a
cursor**, oldest first, of what the caller may read, under the same rules as
`activity_list`. Without a cursor it returns where things stand now, so a follower
starts from the present rather than from the beginning of history. It reads how far
the record goes before reading the entries, so what is written meanwhile is left
for the next read, not skipped; the cursor it returns moves past entries the caller
may not read, so they are not looked through again.

**stamm-http serves the same as server-sent events on `/events`.** It is a read with
the same token as `/mcp`: the scope and permissions of the key decide what is sent.
A stream starts after `Last-Event-ID` or `?after=`, or from now; every event carries
its cursor as its id, so a client that reconnects misses nothing. The stream ends
when the token does, with an `expired` event. Reconnecting with a fresh token is how
a revoked key, a deactivated user or a lost permission takes effect on a stream,
without checking each of them on every poll. Behind it the server reads the
database once a second per stream; changes made by another process, the sync among
them, arrive the same way. stamm-bridge forwards `/events` too, with a fresh token
each time it reconnects.

Webhooks stay outside, as 0002 has it: a relay that follows `/events` and posts
what it receives is all a webhook needs, and it owns its retries.

## Consequences

- The order is exact on SQLite, which lets one writer commit at a time. On Postgres
  a number is taken when a row is inserted and seen when its transaction commits, so
  a later number can be seen before an earlier one; a follower there would need to
  read a short window again, or the cursor would need to be taken from the commit
  order. Postgres is not wired yet.
- A stream behind stamm-bridge reconnects as often as the bridge's tokens expire
  (a minute by default). Nothing is lost, since each reconnect resumes from its
  last event.
- A stream costs one query a second while it is open, so one key may hold five open
  at once (`eventsPerKey`); a sixth is refused with `429`. That is fine for the
  clients a team runs; many open streams would want one reader shared between them.
- The cursor counts everything recorded, what the caller may not read included, so
  a follower can tell how much is being recorded and when, though not what or
  where. Hiding that would mean a cursor per caller, kept by the server.
- A browser's `EventSource` cannot send an `Authorization` header, and stamm-http
  sets no CORS headers: a browser client reads the stream with `fetch`, through a
  proxy that adds both.
