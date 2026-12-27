import type { Behaviors } from "../mcp/behaviors.js";
import type { z } from "zod";
import type { ExternalIssue, ProjectMirror } from "../schema/index.js";
import { SourceComment, SourceIssue, SourceLabel, SourceMilestone, type Connector, type SourceChanges, type SourceChangesInput, type SourceStatus } from "./model.js";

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
  /** Logins over there with no user here, with how many of the texts handed over in this run are theirs. */
  unmappedAuthors: Record<string, number>;
  /** Assignments dropped because the assignee has no user here. */
  unmappedAssignees: Record<string, number>;
  /**
   * What the connector handed over that stamm cannot hold, with why; each is
   * written once it changes over there into something it can.
   */
  skipped: Record<string, string>;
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

/**
 * Each thing the connector told, read on its own: one that stamm cannot hold is
 * set aside under `skipped` instead of stopping every run until it changes. A
 * list told whole that loses one is no longer whole, so nothing is removed for it.
 */
function readChanges(input: SourceChangesInput): { changes: SourceChanges; whole: { labels: boolean; milestones: boolean }; skipped: Record<string, string> } {
  const skipped: Record<string, string> = {};
  const each = <S extends z.ZodTypeAny>(kind: string, schema: S, items: unknown[] | undefined): z.infer<S>[] =>
    (items ?? []).flatMap((item, at) => {
      const read = schema.safeParse(item);
      if (read.success) return [read.data];
      const it = item as { key?: unknown; externalId?: unknown } | null;
      const issue = read.error.issues[0]!;
      skipped[`${kind} ${String(it?.key ?? it?.externalId ?? `#${at}`)}`] = `${issue.path.join(".")}: ${issue.message}`;
      return [];
    });
  const issues = each("issue", SourceIssue, input.issues);
  const comments = each("comment", SourceComment, input.comments);
  const labels = each("label", SourceLabel, input.labels);
  const milestones = each("milestone", SourceMilestone, input.milestones);
  return {
    changes: { issues, comments, labels, milestones },
    whole: { labels: !!input.labels && labels.length === input.labels.length, milestones: !!input.milestones && milestones.length === input.milestones.length },
    skipped,
  };
}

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
  // Trackers name a project in any case; the same project asked for as "Owner/Name" or "owner/name" is one.
  if (mirror.system !== from.system || lower(mirror.sourceUrl) !== lower(from.sourceUrl)) {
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
export async function applyChanges(
  deps: SyncDeps, from: MirrorSource, target: SyncTarget, input: SourceChangesInput,
  /** Filled with the counts as the run goes, so a run that fails can say what it did before. */
  progress: Record<string, number> = {},
): Promise<SyncResult> {
  const { behaviors: b, setClock } = deps;
  const atomically: NonNullable<Behaviors["atomically"]> = b.atomically ?? ((fn) => fn(b));
  const { changes, whole, skipped } = readChanges(input);
  const issues = lastOfEach(changes.issues).sort((x, y) => iso(x.createdAt).localeCompare(iso(y.createdAt)));
  const comments = lastOfEach(changes.comments).sort((x, y) => iso(x.createdAt).localeCompare(iso(y.createdAt)));
  const report: Record<string, number> = Object.assign(progress, {
    issues: issues.length, skipped: Object.keys(skipped).length, existing: 0, created: 0, updated: 0, unchanged: 0,
    commentsCreated: 0, commentsUpdated: 0, commentsSkipped: 0,
    parentsSet: 0, parentsRemoved: 0, parentsMissing: 0,
  });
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

  /**
   * Labels and milestones are found here by what the other system calls them,
   * recorded as refs. One not known yet is taken from those here of its name that
   * stand for nothing (copied before refs were kept), or made. Each is brought up
   * to date, its name too. Told whole, one here that stands for none of them goes.
   * Returns the id here of each external id.
   */
  const byRef = async <H extends { id: string; name: string }, W extends { externalId: string; name: string }>(
    kind: "label" | "milestone", here: H[], told: W[], isWhole: boolean,
    on: { create: (w: W) => Promise<{ id: string }>; update: (h: H, w: W) => Promise<boolean>; remove: (h: H) => Promise<unknown> },
  ): Promise<Map<string, string>> => {
    const count = { created: 0, updated: 0, removed: 0 };
    const refs = new Map((await all((pagination) => b.listExternalRefs({ actorId: A, mirrorId, kind, pagination }))).map((r) => [r.targetId, r.externalId]));
    const byExternal = new Map(here.flatMap((h) => (refs.has(h.id) ? [[refs.get(h.id)!, h] as const] : [])));
    const unclaimed = here.filter((h) => !refs.has(h.id));
    const ids = new Map<string, string>();
    for (const w of lastOfEach(told)) {
      let h = byExternal.get(w.externalId);
      if (!h) {
        const at = unclaimed.findIndex((u) => lower(u.name) === lower(w.name));
        if (at >= 0) {
          h = unclaimed.splice(at, 1)[0]!;
          await b.putExternalRef({ actorId: A, mirrorId, kind, targetId: h.id, externalId: w.externalId });
        }
      }
      if (h) {
        if (await on.update(h, w)) count.updated++;
        ids.set(w.externalId, h.id);
      } else {
        const made = await on.create(w);
        await b.putExternalRef({ actorId: A, mirrorId, kind, targetId: made.id, externalId: w.externalId });
        ids.set(w.externalId, made.id);
        count.created++;
      }
    }
    if (isWhole) {
      const kept = new Set(ids.values());
      for (const h of here) {
        if (kept.has(h.id)) continue;
        await on.remove(h);
        count.removed++;
      }
    }
    for (const [what, n] of Object.entries(count)) report[`${kind}s${what[0]!.toUpperCase()}${what.slice(1)}`] = n;
    return ids;
  };

  const labelFields = (l: SourceLabel) => ({ name: l.name, color: l.color ?? DEFAULT_LABEL_COLOR, description: l.description ?? "" });
  // Those the issues name first: a list told whole is the later word on each.
  const labelIds = await byRef(
    "label", await all((pagination) => b.listLabels({ actorId: A, projectId, pagination })), [...issues.flatMap((i) => i.labels), ...(changes.labels ?? [])], whole.labels, {
      create: (l) => b.createLabel({ actorId: A, projectId, ...labelFields(l) }),
      update: (here, l) => bringUpToDate(labelFields(l), here, (patch) => b.updateLabel({ actorId: A, labelId: here.id, ...patch })),
      remove: (here) => b.deleteLabel({ actorId: A, labelId: here.id }),
    },
  );
  const milestoneFields = (m: SourceMilestone) => ({ name: m.name, description: m.description ?? "", dueDate: m.dueDate ?? null });
  const milestoneIds = await byRef(
    "milestone", await all((pagination) => b.listMilestones({ actorId: A, projectId, pagination })), [...issues.flatMap((i) => (i.milestone ? [i.milestone] : [])), ...(changes.milestones ?? [])], whole.milestones, {
      create: async (m) => {
        const made = await b.createMilestone({ actorId: A, projectId, ...present(milestoneFields(m)), name: m.name });
        if (m.closed) await b.closeMilestone({ actorId: A, milestoneId: made.id });
        return made;
      },
      update: async (here, m) => {
        const changed = await bringUpToDate(milestoneFields(m), here, (patch) => b.updateMilestone({ actorId: A, milestoneId: here.id, ...patch }));
        if (m.closed === (here.status === "closed")) return changed;
        if (m.closed) await b.closeMilestone({ actorId: A, milestoneId: here.id });
        else await b.reopenMilestone({ actorId: A, milestoneId: here.id });
        return true;
      },
      remove: (here) => b.deleteMilestone({ actorId: A, milestoneId: here.id }),
    },
  );

  // --- What is already here ---
  const known = new Map<string, ExternalIssue>((await all((pagination) => b.listExternalIssues({ actorId: A, mirrorId, pagination }))).map((e) => [e.externalId, e]));
  report.existing = issues.filter((i) => known.has(i.externalId)).length;
  const commentsOf = new Map<string, SourceComment[]>();
  for (const c of comments) commentsOf.set(c.issueExternalId, [...(commentsOf.get(c.issueExternalId) ?? []), c]);

  // --- Texts. What the sync user wrote names its author over there, without "@", so it is not a mention.
  // It goes by who wrote the copy, not who would now: a login mapped later keeps its old texts under the
  // sync user, and the name stays on them.
  const descriptionOf = (i: SourceIssue, writer: string): string => {
    const body = i.body ?? "";
    if (writer !== syncUserId) return body;
    return `> [${i.key}](${i.url}) by ${i.author}\n\n${body}`.trimEnd();
  };
  const commentBodyOf = (c: SourceComment, writer: string): string => {
    const by = writer !== syncUserId ? "" : ` by ${c.author}`;
    return `> [${from.label} comment](${c.url})${by}\n\n${c.body ?? ""}`.trimEnd();
  };

  /** Comments of one issue, oldest first. `before` runs ahead of each, with the time it was written. */
  /** Whether it wrote any. */
  const writeComments = async (t: Behaviors, issueId: string, isNew: boolean, ofIssue: SourceComment[], before?: (at: string) => Promise<void>): Promise<boolean> => {
    let wrote = false;
    const copied = new Map<string, { id: string; body: string; authorId: string }>();
    if (!isNew && ofIssue.length > 0) {
      const refs = await all((pagination) => t.listExternalComments({ actorId: A, mirrorId, issueId, pagination }));
      if (refs.length > 0) {
        const byId = new Map((await all((pagination) => t.listComments({ actorId: A, issueId, pagination }))).map((c) => [c.id, c]));
        for (const r of refs) if (byId.has(r.commentId)) copied.set(r.externalId, byId.get(r.commentId)!);
      }
    }
    for (const c of ofIssue) {
      await before?.(iso(c.createdAt));
      const have = copied.get(c.externalId);
      const body = commentBodyOf(c, have?.authorId ?? userFor(c.author));
      if (!have) {
        setClock(iso(c.createdAt));
        const made = await t.createComment({ issueId, actorId: userFor(c.author), body });
        await t.putExternalComment({ actorId: A, mirrorId, commentId: made.id, externalId: c.externalId, externalUrl: c.url });
        report.commentsCreated!++;
        wrote = true;
      } else if (have.body !== body) {
        setClock(iso(c.updatedAt));
        await t.updateComment({ actorId: syncUserId, commentId: have.id, body });
        report.commentsUpdated!++;
        wrote = true;
      }
    }
    return wrote;
  };

  // --- Issues, oldest first, one transaction each ---
  const parentWas = new Map<string, string | undefined>();
  const changedIssues = new Set<string>();
  for (const i of issues) {
    const ref = known.get(i.externalId);
    const fields = (writer: string) => ({
      subject: i.title, description: descriptionOf(i, writer),
      issueTypeId: i.type ? typeIds.get(lower(i.type.name))! : defaultType.id,
      priorityId: i.priority ? priorityIds.get(lower(i.priority.name))! : defaultPriority.id,
    });
    const schedule = { startDate: i.startDate ?? null, dueDate: i.dueDate ?? null };
    const labelIdsOf = unique(i.labels.map((l) => labelIds.get(l.externalId)!));
    const milestone = i.milestone ? milestoneIds.get(i.milestone.externalId) : undefined;
    const assigneeIds = unique(i.assignees.flatMap((a) => mapped.get(lower(a)) ?? []));

    // Counts of an issue whose transaction is rolled back are taken back with it.
    const counted = { ...report };
    await atomically(async (t) => {
      let issueId: string;
      let statusNow: string;
      let lastStatusAt: string;
      let changed = false;
      if (!ref) {
        // Without a history, an open issue is made in the status it has, and a closed one is closed afterwards.
        const initial = i.initialStatus ?? (i.statusChanges?.length || i.status.closed ? { closed: false } : i.status);
        setClock(iso(i.createdAt));
        const writer = userFor(i.author);
        const { description, ...core } = fields(writer);
        const made = await t.createIssue({
          actorId: writer, projectId, statusId: statusOf(initial), labelIds: labelIdsOf, assigneeIds, ...core,
          ...present({ description, milestoneId: milestone, ...schedule }),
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
        if (await bringUpToDate(fields(was.authorId), was, (patch) => t.updateIssue({ ...by, ...patch }))) changed = true;
        if (!sameSet(was.labels.map((l) => l.id), labelIdsOf)) {
          await t.setIssueLabels({ ...by, labelIds: labelIdsOf });
          changed = true;
        }
        if (milestone !== was.milestone?.id) {
          await t.setIssueMilestone({ ...by, milestoneId: milestone ?? null });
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
          changed = true;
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
      if (await writeComments(t, issueId, !ref, commentsOf.get(i.externalId) ?? [], moveUntil)) changed = true;
      await moveUntil();
      if (ref && changed) changedIssues.add(i.externalId);
    }).catch((err: unknown) => {
      Object.assign(report, counted);
      throw err;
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
    if (was === parent) return [];
    changedIssues.add(i.externalId);
    return [{ at: iso(i.updatedAt), childIssueId: known.get(i.externalId)!.issueId, was, parent }];
  });
  // Every parent that changes is let go before any is taken, so issues that change places never pass through a loop.
  for (const m of moves) {
    if (!m.was) continue;
    setClock(m.at);
    await b.setIssueParent({ actorId: syncUserId, childIssueId: m.childIssueId, parentIssueId: null });
    if (!m.parent) report.parentsRemoved!++;
  }
  for (const m of moves) {
    if (!m.parent) continue;
    setClock(m.at);
    await b.setIssueParent({ actorId: syncUserId, childIssueId: m.childIssueId, parentIssueId: m.parent });
    report.parentsSet!++;
  }

  // Counted once the parents are moved: one whose parent alone changed has changed.
  for (const i of issues) if (parentWas.has(i.externalId)) report[changedIssues.has(i.externalId) ? "updated" : "unchanged"]!++;

  setClock(undefined);
  return { report, unmappedAuthors, unmappedAssignees, skipped };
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
  const progress: Record<string, number> = {};
  const failed = async (err: unknown): Promise<void> => {
    if (opts.dryRun) return;
    try {
      setClock(undefined);
      const mirror = await mirrorOf(b, A, opts.project, from);
      if (mirror) await b.recordSyncRun({ actorId: A, mirrorId: mirror.id, outcome: "failed", report: progress, error: (err instanceof Error ? err.message : String(err)).slice(0, 2000) });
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
    result = withNotes(await applyChanges(deps, from, target, fetched.changes, progress));
  } catch (err) {
    await failed(err);
    throw err;
  }
  const mirror = (await mirrorOf(b, A, opts.project, from))!;
  setClock(undefined);
  await b.recordSyncRun({ actorId: A, mirrorId: mirror.id, outcome: "succeeded", cursor: fetched.cursor, report: result.report });
  return result;
}
