import type { Behaviors } from "../mcp/behaviors.js";
import type { ExternalIssue, ProjectMirror } from "../schema/index.js";
import { SourceChanges, type Connector, type SourceChangesInput, type SourceComment, type SourceIssue, type SourceLabel, type SourceMilestone, type SourceStatus } from "./model.js";

export interface SyncDeps {
  /** Behaviors that write as the sync and notify nobody (`sync` and `silent` in CtxOptions). */
  behaviors: Behaviors;
  /** Sets the time the behaviors stamp on what they write; `undefined` is the time it really is. */
  setClock: (iso: string | undefined) => void;
}

/** The project over there, as a mirror records it. */
export interface MirrorSource {
  system: string;
  label: string;
  sourceUrl: string;
  name: string;
}

export interface SyncTarget {
  /** Identifier of the project to mirror into; made when absent. */
  project: string;
  /** Login over there -> login here. Kept with the mirror, so it is given once. */
  userMap?: Record<string, string> | undefined;
  /** Role given to the sync user and to mapped users. */
  roleName?: string | undefined;
}

export interface SyncResult {
  /** Counts of what was done, by name. */
  report: Record<string, number>;
  /** Logins written under the sync user, with how many texts each has. */
  unmappedAuthors: Record<string, number>;
  /** Assignments dropped because the assignee has no user here. */
  unmappedAssignees: Record<string, number>;
}

/** Reads the user list before an admin is known; grants nothing. */
const SYSTEM = "system";
const DEFAULT_LABEL_COLOR = "#ededed";

type Listing<T> = { items: T[]; nextCursor?: string | undefined };
async function all<T>(fetchPage: (pagination: { limit: number; cursor?: string }) => Promise<Listing<T>>): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await fetchPage({ limit: 100, ...(cursor ? { cursor } : {}) });
    out.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

const bump = (rec: Record<string, number>, key: string): void => { rec[key] = (rec[key] ?? 0) + 1; };
const iso = (t: string): string => new Date(t).toISOString();
const lower = (s: string): string => s.toLowerCase();
const sameSet = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));
const unique = <T>(xs: T[]): T[] => [...new Set(xs)];
/** The last of each id, in the order they first came. */
const lastOfEach = <T extends { externalId: string }>(xs: T[]): T[] => [...new Map(xs.map((x) => [x.externalId, x])).values()];

/** Not there, null and empty are all nothing. */
const nothing = (v: unknown): boolean => v === undefined || v === null || v === "";
/** Of `want`, the fields `have` holds otherwise. */
const differing = <T extends Record<string, unknown>>(want: T, have: object): Partial<T> =>
  Object.fromEntries(Object.entries(want).filter(([k, v]) => {
    const h = (have as Record<string, unknown>)[k];
    return nothing(v) ? !nothing(h) : v !== h;
  })) as Partial<T>;
/** `fields` without the ones that hold nothing, for a call that makes something. */
const present = <T extends Record<string, unknown>>(fields: T): { [K in keyof T]?: Exclude<T[K], null | undefined> } =>
  Object.fromEntries(Object.entries(fields).filter(([, v]) => !nothing(v))) as { [K in keyof T]?: Exclude<T[K], null | undefined> };
/** Write the fields of `want` that `have` holds otherwise, if any; whether there were. */
async function bringUpToDate<T extends Record<string, unknown>>(want: T, have: object, write: (patch: Partial<T>) => Promise<unknown>): Promise<boolean> {
  const patch = differing(want, have);
  if (Object.keys(patch).length === 0) return false;
  await write(patch);
  return true;
}

async function adminOf(b: Behaviors) {
  const users = await all((pagination) => b.listUsers({ actorId: SYSTEM, pagination }));
  const admin = users.find((u) => u.kind === "admin");
  if (!admin) throw new Error("No admin user: the sync needs one to set the project up");
  return { users, admin };
}

/** The mirror `identifier` is, null when there is no such project; refuses a project that is something else. */
async function mirrorOf(b: Behaviors, adminId: string, identifier: string, from: MirrorSource): Promise<ProjectMirror | null> {
  const project = await b.getProjectByIdentifier({ actorId: adminId, identifier });
  if (!project) return null;
  const mirror = await b.getProjectMirror({ actorId: adminId, projectId: project.id });
  if (!mirror) throw new Error(`Project "${identifier}" exists and is not a mirror; choose another identifier`);
  if (mirror.system !== from.system || mirror.sourceUrl !== from.sourceUrl) {
    throw new Error(`Project "${identifier}" mirrors ${mirror.sourceUrl}, not ${from.sourceUrl}`);
  }
  return mirror;
}

/**
 * Write what changed over there into the mirrored project, one way. Safe to
 * repeat: an issue or comment already copied is recognised by what the mirror
 * recorded it stands for, so the same change handed over twice changes nothing.
 * The other system wins over what is here; nothing is ever deleted.
 *
 * Times are the other system's: each issue, comment and change of status is
 * written at the moment it happened there, in the order it happened.
 */
export async function applyChanges(deps: SyncDeps, from: MirrorSource, target: SyncTarget, input: SourceChangesInput): Promise<SyncResult> {
  const { behaviors: b, setClock } = deps;
  const atomically: NonNullable<Behaviors["atomically"]> = b.atomically ?? ((fn) => fn(b));
  const changes = SourceChanges.parse(input);
  const issues = lastOfEach(changes.issues).sort((x, y) => iso(x.createdAt).localeCompare(iso(y.createdAt)));
  const comments = lastOfEach(changes.comments).sort((x, y) => iso(x.createdAt).localeCompare(iso(y.createdAt)));
  const report: Record<string, number> = {
    issues: issues.length, existing: 0, created: 0, updated: 0, unchanged: 0,
    commentsCreated: 0, commentsUpdated: 0, commentsSkipped: 0,
    parentsSet: 0, parentsRemoved: 0, parentsMissing: 0,
  };
  const unmappedAuthors: Record<string, number> = {};
  const unmappedAssignees: Record<string, number> = {};
  setClock(undefined);

  // --- Who writes ---
  const { users, admin } = await adminOf(b);
  const A = admin.id;
  const userByLogin = new Map(users.map((u) => [lower(u.login), u]));
  const given = new Map<string, string>();
  for (const [theirs, ours] of Object.entries(target.userMap ?? {})) {
    const user = userByLogin.get(lower(ours));
    if (!user) throw new Error(`No stamm user with login "${ours}" (mapped from ${from.label} user "${theirs}")`);
    given.set(lower(theirs), user.id);
  }
  const roleName = target.roleName ?? "Member";
  const role = (await all((pagination) => b.listRoles({ actorId: A, pagination }))).find((r) => r.name === roleName);
  if (!role) throw new Error(`No role named "${roleName}"`);

  // --- The project and what it mirrors ---
  let mirror = await mirrorOf(b, A, target.project, from);
  if (!mirror) {
    mirror = await atomically(async (t) => {
      const project = await t.createProject({ actorId: A, identifier: target.project, name: from.name, description: `Mirrored from ${from.sourceUrl}` });
      const login = `${from.system}-sync`;
      const syncUser = userByLogin.get(login)
        ?? (await t.createUser({ actorId: A, login, email: `${login}@stamm.local`, displayName: `${from.label} sync` }));
      return t.createProjectMirror({ actorId: A, projectId: project.id, system: from.system, sourceUrl: from.sourceUrl, syncUserId: syncUser.id });
    });
  }
  const mirrorId = mirror.id;
  const projectId = mirror.projectId;
  const syncUserId = mirror.syncUserId;

  const mapped = new Map((await all((pagination) => b.listExternalUsers({ actorId: A, mirrorId, pagination }))).map((u) => [u.externalLogin, u.userId]));
  for (const [externalLogin, userId] of given) {
    if (mapped.get(externalLogin) === userId) continue;
    await b.putExternalUser({ actorId: A, mirrorId, externalLogin, userId });
    mapped.set(externalLogin, userId);
  }
  // Members, so that they read the mirror and can be assigned in it.
  const members = new Set((await all((pagination) => b.listProjectMembers({ actorId: A, projectId, pagination }))).map((m) => m.userId));
  for (const userId of unique([syncUserId, ...mapped.values()])) {
    if (!members.has(userId)) await b.addProjectMember({ actorId: A, projectId, userId, roleIds: [role.id] });
  }
  const userFor = (login: string): string => mapped.get(lower(login)) ?? syncUserId;
  for (const i of issues) {
    if (!mapped.has(lower(i.author))) bump(unmappedAuthors, i.author);
    for (const a of i.assignees) if (!mapped.has(lower(a))) bump(unmappedAssignees, a);
  }
  for (const c of comments) if (!mapped.has(lower(c.author))) bump(unmappedAuthors, c.author);

  // --- What issues name: statuses, types, priorities, labels, milestones ---
  /**
   * Each thing named over there is found here by its name, in any case; made when
   * it is not, and brought up to date by `update` when there is one. Counted as
   * `<kind>Created` and `<kind>Updated`. Returns the id here of each lower-cased name.
   */
  const byName = async <H extends { id: string; name: string }, W extends { name: string }>(
    kind: string, here: H[], named: W[], create: (w: W) => Promise<{ id: string }>, update?: (h: H, w: W) => Promise<boolean>,
  ): Promise<Map<string, string>> => {
    report[`${kind}Created`] = 0;
    if (update) report[`${kind}Updated`] = 0;
    const found = new Map(here.map((h) => [lower(h.name), h]));
    const ids = new Map(here.map((h) => [lower(h.name), h.id]));
    for (const w of new Map(named.map((w) => [lower(w.name), w])).values()) {
      const h = found.get(lower(w.name));
      if (!h) {
        ids.set(lower(w.name), (await create(w)).id);
        report[`${kind}Created`]!++;
      } else if (update && (await update(h, w))) report[`${kind}Updated`]!++;
    }
    return ids;
  };

  const statuses = (await all((pagination) => b.listStatuses({ actorId: A, pagination }))).sort((x, y) => x.sortOrder - y.sortOrder);
  const todo = statuses.find((s) => s.category === "todo");
  const done = statuses.find((s) => s.category === "done");
  if (!todo || !done) throw new Error("Need a to-do status and a done status");
  let order = Math.max(...statuses.map((s) => s.sortOrder));
  const named = issues
    .flatMap((i) => [i.status, ...(i.initialStatus ? [i.initialStatus] : []), ...(i.statusChanges ?? []).map((c) => c.status)])
    .flatMap((s) => (s.name ? [{ name: s.name, closed: s.closed }] : []));
  const statusIds = await byName("statuses", [...statuses], named, async (s) => {
    const made = await b.createStatus({ actorId: A, name: s.name, category: s.closed ? "done" : "todo", sortOrder: ++order });
    statuses.push(made);
    return made;
  });
  const isDone = new Set(statuses.filter((s) => s.category === "done").map((s) => s.id));
  const statusOf = (s: SourceStatus): string => (s.name ? statusIds.get(lower(s.name))! : s.closed ? done.id : todo.id);
  const isIn = (statusId: string, s: SourceStatus): boolean => (s.name ? statusId === statusOf(s) : isDone.has(statusId) === s.closed);

  const types = await all((pagination) => b.listIssueTypes({ actorId: A, pagination }));
  const priorities = await all((pagination) => b.listPriorities({ actorId: A, pagination }));
  const defaultType = types[0];
  const defaultPriority = priorities[0];
  if (!defaultType || !defaultPriority) throw new Error("Need an issue type and a priority");
  const typeIds = await byName("issueTypes", types, issues.flatMap((i) => (i.type ? [i.type] : [])), (t) => b.createIssueType({ actorId: A, name: t.name }));
  const priorityIds = await byName("priorities", priorities, issues.flatMap((i) => (i.priority ? [i.priority] : [])), (p) => b.createPriority({ actorId: A, name: p.name }));

  const labelFields = (l: SourceLabel) => ({ color: l.color ?? DEFAULT_LABEL_COLOR, description: l.description ?? "" });
  const labelIds = await byName(
    "labels", await all((pagination) => b.listLabels({ actorId: A, projectId, pagination })), issues.flatMap((i) => i.labels),
    (l) => b.createLabel({ actorId: A, projectId, name: l.name, ...labelFields(l) }),
    (here, l) => bringUpToDate(labelFields(l), here, (patch) => b.updateLabel({ actorId: A, labelId: here.id, ...patch })),
  );
  const milestoneFields = (m: SourceMilestone) => ({ description: m.description ?? "", dueDate: m.dueDate ?? null });
  const milestoneIds = await byName(
    "milestones", await all((pagination) => b.listMilestones({ actorId: A, projectId, pagination })), issues.flatMap((i) => (i.milestone ? [i.milestone] : [])),
    async (m) => {
      const made = await b.createMilestone({ actorId: A, projectId, name: m.name, ...present(milestoneFields(m)) });
      if (m.closed) await b.closeMilestone({ actorId: A, milestoneId: made.id });
      return made;
    },
    async (here, m) => {
      const changed = await bringUpToDate(milestoneFields(m), here, (patch) => b.updateMilestone({ actorId: A, milestoneId: here.id, ...patch }));
      if (m.closed === (here.status === "closed")) return changed;
      if (m.closed) await b.closeMilestone({ actorId: A, milestoneId: here.id });
      else await b.reopenMilestone({ actorId: A, milestoneId: here.id });
      return true;
    },
  );

  // --- What is already here ---
  const known = new Map<string, ExternalIssue>((await all((pagination) => b.listExternalIssues({ actorId: A, mirrorId, pagination }))).map((e) => [e.externalId, e]));
  report.existing = issues.filter((i) => known.has(i.externalId)).length;
  const commentsOf = new Map<string, SourceComment[]>();
  for (const c of comments) commentsOf.set(c.issueExternalId, [...(commentsOf.get(c.issueExternalId) ?? []), c]);

  // --- Texts. An unmapped author is named in the text, without "@", so it is not a mention. ---
  const descriptionOf = (i: SourceIssue): string => {
    const body = i.body ?? "";
    if (mapped.has(lower(i.author))) return body;
    return `> [${i.key}](${i.url}) by ${i.author}\n\n${body}`.trimEnd();
  };
  const commentBodyOf = (c: SourceComment): string => {
    const by = mapped.has(lower(c.author)) ? "" : ` by ${c.author}`;
    return `> [${from.label} comment](${c.url})${by}\n\n${c.body ?? ""}`.trimEnd();
  };

  /** Comments of one issue, oldest first. `before` runs ahead of each, with the time it was written. */
  const writeComments = async (t: Behaviors, issueId: string, isNew: boolean, ofIssue: SourceComment[], before?: (at: string) => Promise<void>): Promise<void> => {
    const copied = new Map<string, { id: string; body: string }>();
    if (!isNew && ofIssue.length > 0) {
      const refs = await all((pagination) => t.listExternalComments({ actorId: A, mirrorId, issueId, pagination }));
      if (refs.length > 0) {
        const byId = new Map((await all((pagination) => t.listComments({ actorId: A, issueId, pagination }))).map((c) => [c.id, c]));
        for (const r of refs) if (byId.has(r.commentId)) copied.set(r.externalId, byId.get(r.commentId)!);
      }
    }
    for (const c of ofIssue) {
      await before?.(iso(c.createdAt));
      const body = commentBodyOf(c);
      const have = copied.get(c.externalId);
      if (!have) {
        setClock(iso(c.createdAt));
        const made = await t.createComment({ issueId, actorId: userFor(c.author), body });
        await t.putExternalComment({ actorId: A, mirrorId, commentId: made.id, externalId: c.externalId, externalUrl: c.url });
        report.commentsCreated!++;
      } else if (have.body !== body) {
        setClock(iso(c.updatedAt));
        await t.updateComment({ actorId: syncUserId, commentId: have.id, body });
        report.commentsUpdated!++;
      }
    }
  };

  // --- Issues, oldest first, one transaction each ---
  const parentWas = new Map<string, string | undefined>();
  for (const i of issues) {
    const ref = known.get(i.externalId);
    const fields = {
      subject: i.title, description: descriptionOf(i),
      issueTypeId: i.type ? typeIds.get(lower(i.type.name))! : defaultType.id,
      priorityId: i.priority ? priorityIds.get(lower(i.priority.name))! : defaultPriority.id,
    };
    const schedule = { startDate: i.startDate ?? null, dueDate: i.dueDate ?? null };
    const labelIdsOf = unique(i.labels.map((l) => labelIds.get(lower(l.name))!));
    const milestone = i.milestone ? milestoneIds.get(lower(i.milestone.name)) : undefined;
    const assigneeIds = unique(i.assignees.flatMap((a) => mapped.get(lower(a)) ?? []));

    await atomically(async (t) => {
      let issueId: string;
      let statusNow: string;
      let lastStatusAt: string;
      let changed = false;
      if (!ref) {
        // Without a history, an open issue is made in the status it has, and a closed one is closed afterwards.
        const initial = i.initialStatus ?? (i.statusChanges?.length || i.status.closed ? { closed: false } : i.status);
        setClock(iso(i.createdAt));
        const made = await t.createIssue({
          actorId: userFor(i.author), projectId, statusId: statusOf(initial), labelIds: labelIdsOf, assigneeIds,
          subject: fields.subject, issueTypeId: fields.issueTypeId, priorityId: fields.priorityId,
          ...present({ description: fields.description, milestoneId: milestone, ...schedule }),
        });
        issueId = made.id;
        statusNow = made.statusId;
        lastStatusAt = iso(i.createdAt);
        known.set(i.externalId, await t.putExternalIssue({ actorId: A, mirrorId, issueId, externalId: i.externalId, externalKey: i.key, externalUrl: i.url }));
        report.created!++;
      } else {
        issueId = ref.issueId;
        const was = await t.getIssueDetail({ actorId: A, issueId });
        parentWas.set(i.externalId, was.parent?.id);
        statusNow = was.statusId;
        setClock(iso(i.updatedAt));
        const by = { actorId: syncUserId, issueId };
        if (await bringUpToDate(fields, was, (patch) => t.updateIssue({ ...by, ...patch }))) changed = true;
        if (!sameSet(was.labels.map((l) => l.id), labelIdsOf)) {
          await t.setIssueLabels({ ...by, labelIds: labelIdsOf });
          changed = true;
        }
        if (milestone !== was.milestone?.id) {
          await (milestone ? t.setIssueMilestone({ ...by, milestoneId: milestone }) : t.removeIssueMilestone(by));
          changed = true;
        }
        if (!sameSet(was.assignees.map((u) => u.id), assigneeIds)) {
          await t.setIssueAssignees({ ...by, assigneeIds });
          changed = true;
        }
        // A schedule is set whole.
        if (await bringUpToDate(schedule, was.schedule ?? {}, () => t.setIssueSchedule({ ...by, ...present(schedule) }))) changed = true;
        if (ref.externalKey !== i.key || ref.externalUrl !== i.url) {
          known.set(i.externalId, await t.putExternalIssue({ actorId: A, mirrorId, issueId, externalId: i.externalId, externalKey: i.key, externalUrl: i.url }));
        }
        // Changes of status already written are told apart from new ones by when they happened.
        lastStatusAt = i.statusChanges?.length
          ? (await all((pagination) => t.listIssueStatusHistory({ actorId: A, issueId, pagination }))).reduce((at, h) => (h.occurredAt > at ? h.occurredAt : at), "")
          : "";
      }

      // Changes of status and comments are replayed in the order they happened.
      const plan = (i.statusChanges ?? [])
        .map((c) => ({ at: iso(c.at), to: statusOf(c.status) }))
        .filter((c) => c.at > lastStatusAt)
        .sort((x, y) => x.at.localeCompare(y.at));
      if (!isIn(plan.at(-1)?.to ?? statusNow, i.status)) {
        const at = iso(i.status.closed ? (i.closedAt ?? i.updatedAt) : i.updatedAt);
        const latest = plan.at(-1)?.at ?? "";
        plan.push({ at: at > latest ? at : latest, to: statusOf(i.status) });
      }
      const moveUntil = async (until?: string): Promise<void> => {
        while (plan.length > 0 && (until === undefined || plan[0]!.at < until)) {
          const step = plan.shift()!;
          if (step.to === statusNow) continue;
          setClock(step.at);
          await t.transitionIssueStatus({ actorId: syncUserId, issueId, toStatusId: step.to });
          statusNow = step.to;
          changed = true;
        }
      };
      await writeComments(t, issueId, !ref, commentsOf.get(i.externalId) ?? [], moveUntil);
      await moveUntil();
      if (ref) report[changed ? "updated" : "unchanged"]!++;
    });
  }

  // --- Comments on issues that did not change themselves ---
  const inBatch = new Set(issues.map((i) => i.externalId));
  for (const [externalId, ofIssue] of commentsOf) {
    if (inBatch.has(externalId)) continue;
    const ref = known.get(externalId);
    if (!ref) {
      report.commentsSkipped! += ofIssue.length;
      continue;
    }
    await atomically((t) => writeComments(t, ref.issueId, false, ofIssue));
  }

  // --- Parents, once every issue of this run is here: one may name another copied in this run or earlier. ---
  const moves = issues.flatMap((i) => {
    const parent = i.parentExternalId ? known.get(i.parentExternalId)?.issueId : undefined;
    if (i.parentExternalId && !parent) report.parentsMissing!++;
    const was = parentWas.get(i.externalId);
    return was === parent ? [] : [{ at: iso(i.updatedAt), childIssueId: known.get(i.externalId)!.issueId, was, parent }];
  });
  // Every parent that changes is let go before any is taken, so issues that change places never pass through a loop.
  for (const m of moves) {
    if (!m.was) continue;
    setClock(m.at);
    await b.removeIssueParent({ actorId: syncUserId, childIssueId: m.childIssueId });
    if (!m.parent) report.parentsRemoved!++;
  }
  for (const m of moves) {
    if (!m.parent) continue;
    setClock(m.at);
    await b.setIssueParent({ actorId: syncUserId, childIssueId: m.childIssueId, parentIssueId: m.parent });
    report.parentsSet!++;
  }

  setClock(undefined);
  return { report, unmappedAuthors, unmappedAssignees };
}

export interface SyncOptions extends SyncTarget {
  /** The project over there, named the connector's way ("owner/name"). */
  source: string;
  /** Read everything, not only what changed since the last run that succeeded. */
  full?: boolean | undefined;
  /** Report what would be done, and write nothing. */
  dryRun?: boolean | undefined;
}

class DryRun extends Error {
  constructor(readonly result: SyncResult) { super("dry run"); }
}

/**
 * One run of the sync: read what changed since the last run that succeeded,
 * write it, and record how the run ended. A run that fails records no cursor, so
 * the next one reads again from where the last good one left off.
 */
export async function runSync(deps: SyncDeps, connector: Connector, opts: SyncOptions): Promise<SyncResult & { cursor: string }> {
  const { behaviors: b, setClock } = deps;
  const from: MirrorSource = { system: connector.system, label: connector.label, ...connector.describe(opts.source) };
  const target: SyncTarget = { project: opts.project, userMap: opts.userMap, roleName: opts.roleName };
  setClock(undefined);
  const A = (await adminOf(b)).admin.id;
  const before = await mirrorOf(b, A, opts.project, from);
  const since = before && !opts.full
    ? (await b.listSyncRuns({ actorId: A, projectId: before.projectId, outcome: "succeeded", pagination: { limit: 1 } })).items[0]?.cursor
    : undefined;

  /** Record the failure, if there is a mirror to record it on. Never hides the error it is about. */
  const failed = async (err: unknown): Promise<void> => {
    if (opts.dryRun) return;
    try {
      setClock(undefined);
      const mirror = await mirrorOf(b, A, opts.project, from);
      if (mirror) await b.recordSyncRun({ actorId: A, mirrorId: mirror.id, outcome: "failed", report: {}, error: (err instanceof Error ? err.message : String(err)).slice(0, 2000) });
    } catch { /* the original error is the one to report */ }
  };

  let fetched: Awaited<ReturnType<Connector["fetch"]>>;
  try {
    fetched = await connector.fetch(opts.source, since);
  } catch (err) {
    await failed(err);
    throw err;
  }
  const withNotes = (result: SyncResult): SyncResult & { cursor: string } => ({ ...result, report: { ...result.report, ...fetched.notes }, cursor: fetched.cursor });

  if (opts.dryRun) {
    // Do it all in one transaction and roll it back: the report is then what a real run would do.
    if (!b.atomically) throw new Error("A dry run needs a backend that can roll back");
    try {
      await b.atomically(async (t) => { throw new DryRun(await applyChanges({ behaviors: t, setClock }, from, target, fetched.changes)); });
    } catch (err) {
      setClock(undefined);
      if (err instanceof DryRun) return withNotes(err.result);
      throw err;
    }
  }

  let result: SyncResult & { cursor: string };
  try {
    result = withNotes(await applyChanges(deps, from, target, fetched.changes));
  } catch (err) {
    await failed(err);
    throw err;
  }
  const mirror = (await mirrorOf(b, A, opts.project, from))!;
  setClock(undefined);
  await b.recordSyncRun({ actorId: A, mirrorId: mirror.id, outcome: "succeeded", cursor: fetched.cursor, report: result.report });
  return result;
}
