# 12. A mirrored project is read-only, and the sync runs outside the server

- Status: Accepted
- Date: 2026-11-29

## Context

`stamm-import-github` copied a GitHub repository's issues into a project, one way,
and could be run again. Everything that made it a sync rather than an import was
borrowed or missing. Which GitHub issue an issue stood for lived in a custom field,
and which comment in the first line of the body. Nothing remembered how far it had
read, so every run read everything. Who was who was passed on each run. And the
project stayed writable: an edit made in stamm was silently overwritten by the next
run, because GitHub wins.

The same thing is wanted for Redmine and Backlog, which have statuses, trackers and
priorities of their own and keep the history of an issue's status.

[0002](0002-stamm-is-an-issue-tracking-system-of-record.md) put webhooks and
automation outside stamm as integration and transport concerns: retries, ordering,
back-pressure. Reading another system on a schedule is the same kind of thing.

## Decision

**A project can be a mirror**: a one-way copy of a project in another issue tracker.
That is a fact about the project, stored with it (`ProjectMirror`), not a way of
configuring roles.

**A mirror is read-only for everyone but the sync**, a global admin included. A
change belongs in the other system; one made here would be lost or would hide what
is there. The refusal is its own error and names the other system. It is checked
where writes are gated (`assertCanWrite`) and in the few writes that are gated some
other way: transitions, which the workflow decides; labels, categories and workflow
settings, which only an admin makes; watching. A test lists every write there is
and fails on one that is neither refused nor left open for a stated reason.

What stays writable is what is not copied: who is a member, who may read, the
project's own settings, and each reader's own views and board order.

**Being the sync is a property of the caller, not of a user.** It is a flag on the
context that only an in-process caller can set, like `silent`. No transport can ask
for it, so the sync user's key opens nothing.

**Whoever the sync writes as acts as a global admin.** Roles, who sees which issue,
and the workflow say what people may do here, and nobody does anything here. The
actor of a copied write says who did it over there. Were the sync held to any of
them, a role edited later, or a status added after the workflow was written, would
stop every run. The permission layer answers this in one place (`isGlobalAdmin`), so
every gate built on it agrees. The flag already stands for a trusted in-process
caller with the database in hand; the sync writes only into the mirror it was named
and into what an admin makes anyway (statuses, types, priorities).

**stamm records what a copy stands for**, in rows with foreign keys
([0008](0008-the-database-guards-references.md)): the issue and the comment over
there, who is who, and each run of the sync with the cursor it reached. The cursor
of the latest run that succeeded is where the next one reads from. A failed run
records none, so nothing it missed is skipped.

**Readers are told.** A project says what it mirrors and when it last synced; an
issue says where it comes from; the runs can be listed. A generated client can then
hide its edit controls and show how fresh the copy is. These are the only parts
exposed as tools.

**Reading the other system stays outside the server** (`stamm-sync`). A connector
reads its system and translates into a form that is no tracker's own
(`src/sync/model.ts`); one shared routine writes that into the mirror
(`src/sync/apply.ts`), at the times things happened over there and without
notifications. stamm does not schedule runs and does not store the other system's
credentials. 0002 stands as it is.

The neutral form names a status by name, or only as open or closed; carries the
history of status changes when the system keeps one; and has room for tracker,
priority and dates. GitHub uses the least of it. Each thing in it is told as it is
now, whole: what it leaves out, it does not have, and the copy here loses it. A
parent outside the mirror is no parent here. Where stamm cannot be without a value
(an issue's type and priority, a label's colour), the first or plain one stands in. Statuses, issue types and
priorities are matched by name and made when missing; a new status is done when the
other system calls it closed, and to-do otherwise.

Labels and milestones belong to the project, as they do over there, so they are known
by what the other system calls them, not by name: a rename over there, in case alone
too, renames the copy here, and two labels of one name over there stay two. When a
connector can tell every label and milestone there is, it does, and one here that
stands for none of them is removed. GitHub reads both whole on every run; they are
few, and have no "since".

A thing the neutral form cannot hold (a title too long, a URL that is none) is set
aside with why, and the run goes on; it is written once it changes over there into
something stamm can hold. A list told whole that lost one this way is not taken as
whole.

## Consequences

- An admin cannot fix a typo in a mirrored issue. That is the point; the fix is made
  over there and arrives with the next run.
- A project that already has issues cannot become a mirror, and a mirror cannot yet be
  turned back into an ordinary project. Cutting over from the other system to stamm
  needs that, and is not built.
- No issue or comment is deleted. One deleted over there stays here, since a run sees
  only what changed. What is taken off over there is taken off here: an issue's
  labels, assignees, milestone, dates and parent, a milestone's due date and
  description, a label's description, and labels and milestones themselves. Estimates are not copied: nothing here takes
  one away, so a copy could not follow one taken away over there. Attachments'
  contents and logged time are not copied either.
- A connector has to report an issue whose parent changed. If it does not, a run can
  meet a parent that would close a loop with an older one, and fails until a
  `--full` run brings every issue at once.
- A status the sync makes lands in the to-do or done category. One that means "in
  progress" has to be recategorized by an admin, once.
- Statuses, issue types and priorities are the workspace's, so mirroring a tracker
  with its own adds to what every project can use.
- Who wrote a copy here is fixed when it is made. A text the sync user wrote keeps
  the line naming its author over there, even after `--map` names who they are here;
  only what they write from then on is theirs. The first run after `--map` is
  forgotten takes their assignments off. `--dry-run` does the whole run in a
  transaction and rolls it back, so its report is exact; run it first.
- A connector without stable ids for labels and milestones cannot be written. Every
  tracker this is meant for has them.
- Projects made by `stamm-import-github` are converted by migration 0018. Who is who
  was never stored, so `--map` is given once more.
- Running inside the server later would change who starts a run and nothing else:
  the routine that writes is already separate from the one that reads.
