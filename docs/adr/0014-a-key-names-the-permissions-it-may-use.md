# 14. A key names the permissions it may use

- Status: Accepted
- Date: 2026-12-29

## Context

An agent connected to stamm reads issues and comments, and some of that text is
written by people nobody vetted: a mirror of a public repository takes in whatever
anyone writes there ([0012](0012-mirrors-are-read-only-and-sync-runs-outside.md)). Text
an agent reads can tell it what to do. Nothing stamm does to the text stops that:
marking it as foreign is a request the model may ignore, and splitting one agent's
access across two keys changes nothing while the same agent holds both.

What stamm decides is what a request may do. A key could only be narrowed to some
projects or to reading; an agent that should write had its user's whole role,
deleting issues included, and deleting an issue cannot be undone.

## Decision

**A key's scope may list permissions** (`permissions`). Of what its user's roles grant,
the key uses only those; it never grants what the roles do not. A write no permission
names (watching an issue, reading one's own notifications) stays open, as it does for
any key that may write.

**Such a key never acts as a global admin**, like a project-limited key: the admin
bypass grants every permission. It is not offered the tools that write past one
project, and it cannot issue a wider key for its user.

Which permissions an agent gets is decided by whoever issues its key, not fixed in
stamm: what may be undone, and what an agent is trusted with, differs between teams.

## Consequences

- The user's role and the key's list are both checked on every write; changing the
  role later still narrows the key.
- A permission added to stamm later is not in any existing key's list, so it is off
  for those keys until a key is issued with it.
- An admin who wants an agent to act as an admin cannot narrow its permissions at the
  same time.
