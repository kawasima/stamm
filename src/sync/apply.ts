import type { Behaviors } from "../mcp/behaviors.js";
import type { ExternalIssue, ProjectMirror } from "../schema/index.js";
import { SourceChanges, type Connector, type SourceChangesInput, type SourceComment, type SourceIssue, type SourceStatus } from "./model.js";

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
    labelsCreated: 0, milestonesCreated: 0, statusesCreated: 0, issueTypesCreated: 0, prioritiesCreated: 0,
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

  // --- What issues are made of: statuses, types, priorities, labels, milestones ---
  const statuses = (await all((pagination) => b.listStatuses({ actorId: A, pagination }))).sort((x, y) => x.sortOrder - y.sortOrder);
  const todo = statuses.find((s) => s.category === "todo");
  const done = statuses.find((s) => s.category === "done");
  if (!todo || !done) throw new Error("Need a to-do status and a done status");
  const isDone = new Set(statuses.filter((s) => s.category === "done").map((s) => s.id));
  const statusByName = new Map(statuses.map((s) => [lower(s.name), s.id]));
  const namedStatuses = issues.flatMap((i) => [i.status, ...(i.initialStatus ? [i.initialStatus] : []), ...(i.statusChanges ?? []).map((c) => c.status)]).filter((s) => s.name);
  let order = Math.max(...statuses.map((s) => s.sortOrder));
  for (const s of namedStatuses) {
    if (statusByName.has(lower(s.name!))) continue;
    const made = await b.createStatus({ actorId: A, name: s.name!, category: s.closed ? "done" : "todo", sortOrder: ++order });
    statuses.push(made);
    statusByName.set(lower(made.name), made.id);
    if (made.category === "done") isDone.add(made.id);
    report.statusesCreated!++;
  }
  const statusOf = (s: SourceStatus): string => (s.name ? statusByName.get(lower(s.name))! : s.closed ? done.id : todo.id);
  const isIn = (statusId: string, s: SourceStatus): boolean => (s.name ? statusId === statusOf(s) : isDone.has(statusId) === s.closed);

  const types = await all((pagination) => b.listIssueTypes({ actorId: A, pagination }));
  const priorities = await all((pagination) => b.listPriorities({ actorId: A, pagination }));
  const defaultType = types[0];
  const defaultPriority = priorities[0];
  if (!defaultType || !defaultPriority) throw new Error("Need an issue type and a priority");
  const typeByName = new Map(types.map((t) => [lower(t.name), t.id]));
  const priorityByName = new Map(priorities.map((p) => [lower(p.name), p.id]));
  for (const i of issues) {
    if (i.type && !typeByName.has(lower(i.type.name))) {
      typeByName.set(lower(i.type.name), (await b.createIssueType({ actorId: A, name: i.type.name })).id);
      report.issueTypesCreated!++;
    }
    if (i.priority && !priorityByName.has(lower(i.priority.name))) {
      priorityByName.set(lower(i.priority.name), (await b.createPriority({ actorId: A, name: i.priority.name })).id);
      report.prioritiesCreated!++;
    }
  }
  const typeOf = (i: SourceIssue): string | undefined => (i.type ? typeByName.get(lower(i.type.name)) : undefined);
  const priorityOf = (i: SourceIssue): string | undefined => (i.priority ? priorityByName.get(lower(i.priority.name)) : undefined);

  const labelsHere = new Map((await all((pagination) => b.listLabels({ actorId: A, projectId, pagination }))).map((l) => [l.name, l]));
  const labelId = new Map([...labelsHere].map(([name, l]) => [name, l.id]));
  for (const l of new Map(issues.flatMap((i) => i.labels).map((l) => [l.name, l])).values()) {
    const here = labelsHere.get(l.name);
    if (here) {
      // A label's colour and description are told with every issue that carries it; take them when given.
      const patch = { ...(l.color && l.color.toLowerCase() !== here.color.toLowerCase() ? { color: l.color } : {}), ...(l.description && l.description !== here.description ? { description: l.description } : {}) };
      if (Object.keys(patch).length > 0) await b.updateLabel({ actorId: A, labelId: here.id, ...patch });
      continue;
    }
    const made = await b.createLabel({ actorId: A, projectId, name: l.name, color: l.color ?? DEFAULT_LABEL_COLOR, ...(l.description ? { description: l.description } : {}) });
    labelId.set(l.name, made.id);
    report.labelsCreated!++;
  }
  const milestonesHere = new Map((await all((pagination) => b.listMilestones({ actorId: A, projectId, pagination }))).map((m) => [m.name, m]));
  const milestoneId = new Map([...milestonesHere].map(([name, m]) => [name, m.id]));
  for (const m of new Map(issues.flatMap((i) => (i.milestone ? [i.milestone] : [])).map((m) => [m.name, m])).values()) {
    const here = milestonesHere.get(m.name);
    if (here) {
      const patch = { ...(m.description && m.description !== here.description ? { description: m.description } : {}), ...(m.dueDate && m.dueDate !== here.dueDate ? { dueDate: m.dueDate } : {}) };
      if (Object.keys(patch).length > 0) await b.updateMilestone({ actorId: A, milestoneId: here.id, ...patch });
      if (m.closed && here.status !== "closed") await b.closeMilestone({ actorId: A, milestoneId: here.id });
      if (!m.closed && here.status === "closed") await b.reopenMilestone({ actorId: A, milestoneId: here.id });
      continue;
    }
    const made = await b.createMilestone({ actorId: A, projectId, name: m.name, ...(m.description ? { description: m.description } : {}), ...(m.dueDate ? { dueDate: m.dueDate } : {}) });
    if (m.closed) await b.closeMilestone({ actorId: A, milestoneId: made.id });
    milestoneId.set(m.name, made.id);
    report.milestonesCreated!++;
  }

  // --- What is already here ---
  const known = new Map<string, ExternalIssue>((await all((pagination) => b.listExternalIssues({ actorId: A, mirrorId, pagination }))).map((e) => [e.externalId, e]));
  report.existing = issues.filter((i) => known.has(i.externalId)).length;
  const commentsOf = new Map<string, SourceComment[]>();
  for (const c of comments) commentsOf.set(c.issueExternalId, [...(commentsOf.get(c.issueExternalId) ?? []), c]);

  // --- Texts. An unmapped author is named in the text, without "@", so it is not a mention. ---
  const descriptionOf = (i: SourceIssue): string | undefined => {
    const body = i.body ?? "";
    if (mapped.has(lower(i.author))) return body || undefined;
    return `> [${i.key}](${i.url}) by ${i.author}\n\n${body}`.trimEnd();
  };
  const commentBodyOf = (c: SourceComment): string => {
    const by = mapped.has(lower(c.author)) ? "" : ` by ${c.author}`;
    return `> [${from.label} comment](${c.url})${by}\n\n${c.body ?? ""}`.trimEnd();
  };

  /** Comments of one issue, oldest first. `before` runs ahead of each, with the time it was written. */
  const writeComments = async (t: Behaviors, issueId: string, isNew: boolean, ofIssue: SourceComment[], before?: (at: string) => Promise<void>): Promise<void> => {
    const present = new Map<string, { id: string; body: string; authorId: string }>();
    if (!isNew && ofIssue.length > 0) {
      const refs = await all((pagination) => t.listExternalComments({ actorId: A, mirrorId, issueId, pagination }));
      if (refs.length > 0) {
        const byId = new Map((await all((pagination) => t.listComments({ actorId: A, issueId, pagination }))).map((c) => [c.id, c]));
        for (const r of refs) if (byId.has(r.commentId)) present.set(r.externalId, byId.get(r.commentId)!);
      }
    }
    for (const c of ofIssue) {
      await before?.(iso(c.createdAt));
      const body = commentBodyOf(c);
      const have = present.get(c.externalId);
      if (!have) {
        setClock(iso(c.createdAt));
        const made = await t.createComment({ issueId, actorId: userFor(c.author), body });
        await t.putExternalComment({ actorId: A, mirrorId, commentId: made.id, externalId: c.externalId, externalUrl: c.url });
        report.commentsCreated!++;
      } else if (have.body !== body) {
        setClock(iso(c.updatedAt));
        // As the admin: whoever wrote it may have left the project since.
        await t.updateComment({ actorId: A, commentId: have.id, body });
        report.commentsUpdated!++;
      }
    }
  };

  // --- Issues, oldest first, one transaction each ---
  const parentWas = new Map<string, string | undefined>();
  for (const i of issues) {
    const ref = known.get(i.externalId);
    const typeId = typeOf(i);
    const priorityId = priorityOf(i);
    const labelIds = unique(i.labels.map((l) => labelId.get(l.name)!));
    const milestone = i.milestone ? milestoneId.get(i.milestone.name) : undefined;
    const description = descriptionOf(i);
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
          actorId: userFor(i.author), projectId, issueTypeId: typeId ?? defaultType.id, priorityId: priorityId ?? defaultPriority.id, statusId: statusOf(initial),
          subject: i.title, ...(description ? { description } : {}), labelIds, assigneeIds,
          ...(milestone ? { milestoneId: milestone } : {}),
          ...(i.startDate ? { startDate: i.startDate } : {}), ...(i.dueDate ? { dueDate: i.dueDate } : {}),
          ...(i.estimatedHours !== undefined ? { estimatedHours: i.estimatedHours } : {}),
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
        const patch = {
          ...(was.subject !== i.title ? { subject: i.title } : {}),
          ...((was.description ?? "") !== (description ?? "") ? { description: description ?? "" } : {}),
          ...(typeId && typeId !== was.issueTypeId ? { issueTypeId: typeId } : {}),
          ...(priorityId && priorityId !== was.priorityId ? { priorityId } : {}),
        };
        if (Object.keys(patch).length > 0) {
          await t.updateIssue({ actorId: syncUserId, issueId, ...patch });
          changed = true;
        }
        if (!sameSet(was.labels.map((l) => l.id), labelIds)) {
          await t.setIssueLabels({ actorId: syncUserId, issueId, labelIds });
          changed = true;
        }
        if (milestone && milestone !== was.milestone?.id) {
          await t.setIssueMilestone({ actorId: syncUserId, issueId, milestoneId: milestone });
          changed = true;
        } else if (!milestone && was.milestone) {
          await t.removeIssueMilestone({ actorId: syncUserId, issueId });
          changed = true;
        }
        if (!sameSet(was.assignees.map((u) => u.id), assigneeIds)) {
          await t.setIssueAssignees({ actorId: syncUserId, issueId, assigneeIds });
          changed = true;
        }
        if (i.startDate !== was.schedule?.startDate || i.dueDate !== was.schedule?.dueDate) {
          await t.setIssueSchedule({ actorId: syncUserId, issueId, ...(i.startDate ? { startDate: i.startDate } : {}), ...(i.dueDate ? { dueDate: i.dueDate } : {}) });
          changed = true;
        }
        if (i.estimatedHours !== undefined && i.estimatedHours !== was.estimation?.estimatedHours) {
          await t.setIssueEstimation({ actorId: syncUserId, issueId, estimatedHours: i.estimatedHours });
          changed = true;
        }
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

  // --- Parents, once every issue of this run is here. One changed alone may name a parent copied earlier. ---
  // Old ones go first, so that two issues that changed places do not pass through a loop.
  const wanted = new Map<string, string | undefined>();
  for (const i of issues) {
    const parent = i.parentExternalId ? known.get(i.parentExternalId) : undefined;
    if (i.parentExternalId && !parent) report.parentsMissing!++;
    wanted.set(i.externalId, parent?.issueId);
  }
  for (const i of issues) {
    const was = parentWas.get(i.externalId);
    if (!was || was === wanted.get(i.externalId)) continue;
    setClock(iso(i.updatedAt));
    await b.removeIssueParent({ actorId: syncUserId, childIssueId: known.get(i.externalId)!.issueId });
    report.parentsRemoved!++;
  }
  for (const i of issues) {
    const parentIssueId = wanted.get(i.externalId);
    if (!parentIssueId || parentWas.get(i.externalId) === parentIssueId) continue;
    setClock(iso(i.updatedAt));
    await b.setIssueParent({ actorId: syncUserId, childIssueId: known.get(i.externalId)!.issueId, parentIssueId });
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
