import { sql } from "kysely";
import {
  Project,
  ProjectCategory,
  ProjectHierarchy,
} from "../../schema/index.js";
import { ProjectMembership } from "../../schema/intersection.js";
import type { Behaviors } from "../../mcp/behaviors.js";
import type { Ctx } from "../ctx.js";
import { ConflictError, NotFoundError } from "../errors.js";
import { makeCodec } from "../db/codec.js";
import { contains, listPage, text } from "../listing.js";
import { assertGlobalAdmin, assertCanReadProject, canReadProject, isGlobalAdmin } from "../permissions.js";
import { assertNoCycle } from "../references.js";
import { inTransaction } from "../tx.js";
import { patch, updatable } from "../patch.js";
import * as B from "../../behavior/index.js";
import { appendActivity } from "../timeline.js";
import { mirrorInfoOf, withInfo } from "../mirrors.js";

type ProjectMethods =
  | "createProject" | "getProject" | "getProjectByIdentifier" | "updateProject" | "deleteProject" | "listProjects"
  | "archiveProject" | "unarchiveProject" | "setProjectVisibility" | "setProjectParent"
  | "listProjectMembers" | "addProjectMember" | "updateProjectMember" | "removeProjectMember";

export function projectBehaviors(ctx: Ctx): Pick<Behaviors, ProjectMethods> {
  const db = ctx.db;
  const projectCodec = makeCodec(Project);
  const categoryCodec = makeCodec(ProjectCategory);
  const hierarchyCodec = makeCodec(ProjectHierarchy);

  // ProjectMembership.roleIds is normalized into project_membership_roles; the
  // membership value is assembled (decoded) from the membership row + its role rows.
  const writeRoles = async (
    trx: typeof db,
    membershipId: string,
    roleIds: string[],
  ): Promise<void> => {
    await trx.deleteFrom("project_membership_roles").where("membership_id", "=", membershipId).execute();
    for (const roleId of roleIds) {
      await trx.insertInto("project_membership_roles").values({ id: ctx.genId(), membership_id: membershipId, role_id: roleId }).execute();
    }
  };

  const loadCategory = async (projectId: string): Promise<ProjectCategory> => {
    const row = await db.selectFrom("project_categories").selectAll().where("project_id", "=", projectId).executeTakeFirst();
    if (!row) throw new NotFoundError("Project", projectId);
    return categoryCodec.decode(row);
  };

  const setCategory = async (cat: ProjectCategory): Promise<ProjectCategory> => {
    await db.updateTable("project_categories").set(categoryCodec.encode(cat) as never).where("id", "=", cat.id).execute();
    return cat;
  };

  const impl: Pick<Behaviors, ProjectMethods> = {
    createProject: async (args) => {
      await assertGlobalAdmin(ctx, args.actorId);
      const project = Project.parse({
        id: ctx.genId(),
        identifier: args.identifier,
        name: args.name,
        description: args.description,
      });
      await inTransaction(db, async (trx) => {
        await trx.insertInto("projects").values(projectCodec.encode(project) as never).execute();
        const category = ProjectCategory.parse({
          id: ctx.genId(),
          projectId: project.id,
          visibility: args.visibility ?? "public",
          lifecycle: "active",
        });
        await trx.insertInto("project_categories").values(categoryCodec.encode(category) as never).execute();
        if (args.parentProjectId) {
          const h = ProjectHierarchy.parse({ id: ctx.genId(), parentProjectId: args.parentProjectId, childProjectId: project.id });
          await trx.insertInto("project_hierarchies").values(hierarchyCodec.encode(h) as never).execute();
        }
      });
      return project;
    },

    getProject: async ({ actorId, projectId }) => {
      const row = await db.selectFrom("projects").selectAll().where("id", "=", projectId).executeTakeFirst();
      if (!row) throw new NotFoundError("Project", projectId);
      await assertCanReadProject(ctx, projectId, actorId);
      return withInfo(projectCodec.decode(row), "mirror", await mirrorInfoOf(ctx, [projectId]));
    },

    getProjectByIdentifier: async ({ actorId, identifier }) => {
      // A lookup by natural key: absence is an ordinary outcome (it enables
      // get-or-create), not an error. Return null rather than throwing — and
      // treat a private project the actor can't read as absent, so this can't be
      // used to probe for the existence of hidden projects.
      const row = await db.selectFrom("projects").selectAll().where("identifier", "=", identifier).executeTakeFirst();
      if (!row) return null;
      if (!(await canReadProject(ctx, row.id, actorId))) return null;
      return withInfo(projectCodec.decode(row), "mirror", await mirrorInfoOf(ctx, [row.id]));
    },

    updateProject: async (args) => {
      await assertGlobalAdmin(ctx, args.actorId);
      const row = await db.selectFrom("projects").selectAll().where("id", "=", args.projectId).executeTakeFirst();
      if (!row) throw new NotFoundError("Project", args.projectId);
      // An empty Code of Conduct is none.
      const told = args.codeOfConduct === "" ? { ...args, codeOfConduct: null } : args;
      const { next, touched } = patch(updatable(B.UpdateProject), projectCodec.decode(row), told);
      if (touched.includes("codeOfConduct")) {
        if (next.codeOfConduct === undefined) delete next.codeOfConductUpdatedAt;
        else next.codeOfConductUpdatedAt = ctx.now();
        touched.push("codeOfConductUpdatedAt");
      }
      const merged = Project.parse(next);
      if (touched.length) await db.updateTable("projects").set(projectCodec.encodeFields(merged, touched) as never).where("id", "=", args.projectId).execute();
      return merged;
    },

    deleteProject: async ({ actorId, projectId }) => {
      await assertGlobalAdmin(ctx, actorId);
      const res = await db.deleteFrom("projects").where("id", "=", projectId).executeTakeFirst();
      if (Number(res.numDeletedRows ?? 0) === 0) throw new NotFoundError("Project", projectId);
    },

    listProjects: async (args) => {
      // project_categories is 1:1 with projects, so an inner join is safe and
      // lets visibility/lifecycle filter without correlated-subquery typing pain.
      let q = db
        .selectFrom("projects")
        .innerJoin("project_categories", "project_categories.project_id", "projects.id")
        .selectAll("projects");

      if (args.visibility) q = q.where("project_categories.visibility", "=", args.visibility);
      if (args.lifecycle) q = q.where("project_categories.lifecycle", "=", args.lifecycle);
      if (args.parentProjectId) {
        // The children of a project they cannot read are none, or the list would tell them it is there.
        if (!(await canReadProject(ctx, args.parentProjectId, args.actorId))) return { items: [] };
        q = q
          .innerJoin("project_hierarchies", "project_hierarchies.child_project_id", "projects.id")
          .where("project_hierarchies.parent_project_id", "=", args.parentProjectId);
      }
      if (args.memberUserId) {
        q = q
          .innerJoin("project_memberships", "project_memberships.project_id", "projects.id")
          .where("project_memberships.user_id", "=", args.memberUserId);
      }
      if (args.query) {
        q = q.where(sql<boolean>`(${contains(sql.ref("projects.name"), args.query)} or ${contains(sql.ref("projects.identifier"), args.query)})`);
      }
      if (ctx.scope?.projectIds) q = q.where("projects.id", "in", ctx.scope.projectIds);
      // Visibility scoping: non-admins see only public projects and those they
      // are a member of. A private project is otherwise omitted entirely.
      if (!(await isGlobalAdmin(ctx, args.actorId))) {
        const A = args.actorId;
        q = q.where((eb) =>
          eb.or([
            eb("project_categories.visibility", "=", "public"),
            eb.exists(
              eb.selectFrom("project_memberships as pm")
                .select("pm.id")
                .whereRef("pm.project_id", "=", "projects.id")
                .where("pm.user_id", "=", A),
            ),
          ]),
        );
      }
      const by = args.sortBy ?? "identifier";
      const page = await listPage(q, { name: `projects ${by}`, keys: [text(`projects.${by}`, args.sortDirection ?? "asc")] }, "projects.id", args.pagination);
      const mirrors = await mirrorInfoOf(ctx, page.items.map((r) => r.id as string));
      return { items: page.items.map((r) => withInfo(projectCodec.decode(r), "mirror", mirrors)), nextCursor: page.nextCursor };
    },

    archiveProject: async ({ actorId, projectId }) => {
      await assertGlobalAdmin(ctx, actorId);
      return setCategory({ ...(await loadCategory(projectId)), lifecycle: "archived" });
    },
    unarchiveProject: async ({ actorId, projectId }) => {
      await assertGlobalAdmin(ctx, actorId);
      return setCategory({ ...(await loadCategory(projectId)), lifecycle: "active" });
    },
    setProjectVisibility: async ({ actorId, projectId, visibility }) => {
      await assertGlobalAdmin(ctx, actorId);
      return setCategory({ ...(await loadCategory(projectId)), visibility });
    },

    setProjectParent: async ({ actorId, childProjectId, parentProjectId }) => {
      await assertGlobalAdmin(ctx, actorId);
      if (parentProjectId === null) {
        await db.deleteFrom("project_hierarchies").where("child_project_id", "=", childProjectId).execute();
        return null;
      }
      const h = ProjectHierarchy.parse({ id: ctx.genId(), parentProjectId, childProjectId });
      await inTransaction(db, async (trx) => {
        await trx.deleteFrom("project_hierarchies").where("child_project_id", "=", childProjectId).execute();
        await assertNoCycle(trx, { table: "project_hierarchies", child: "child_project_id", parent: "parent_project_id" }, childProjectId, parentProjectId);
        await trx.insertInto("project_hierarchies").values(hierarchyCodec.encode(h) as never).execute();
      });
      return h;
    },

    addProjectMember: async ({ actorId, projectId, userId, roleIds }) => {
      await assertGlobalAdmin(ctx, actorId);
      const existing = await db.selectFrom("project_memberships").select("id").where("project_id", "=", projectId).where("user_id", "=", userId).executeTakeFirst();
      if (existing) throw new ConflictError(`User ${userId} is already a member of project ${projectId}`);
      const id = ctx.genId();
      await inTransaction(db, async (trx) => {
        await trx.insertInto("project_memberships").values({ id, project_id: projectId, user_id: userId }).execute();
        await writeRoles(trx as typeof db, id, roleIds);
      });
      return ProjectMembership.parse({ id, projectId, userId, roleIds });
    },

    updateProjectMember: async ({ actorId, projectId, userId, roleIds }) => {
      await assertGlobalAdmin(ctx, actorId);
      const row = await db.selectFrom("project_memberships").selectAll().where("project_id", "=", projectId).where("user_id", "=", userId).executeTakeFirst();
      if (!row) throw new NotFoundError("ProjectMembership", `${projectId}/${userId}`);
      await inTransaction(db, async (trx) => writeRoles(trx as typeof db, row.id, roleIds));
      return ProjectMembership.parse({ id: row.id, projectId, userId, roleIds });
    },

    removeProjectMember: async ({ actorId, projectId, userId }) => {
      await assertGlobalAdmin(ctx, actorId);
      const row = await db.selectFrom("project_memberships").select("id").where("project_id", "=", projectId).where("user_id", "=", userId).executeTakeFirst();
      if (!row) throw new NotFoundError("ProjectMembership", `${projectId}/${userId}`);
      await inTransaction(db, async (trx) => {
        // Assignees are members, so leaving takes them off the project's issues.
        const assigned = await trx.selectFrom("issue_assignees as ia").innerJoin("issues as i", "i.id", "ia.issue_id")
          .select(["ia.id as id", "i.id as issueId"]).where("i.project_id", "=", projectId).where("ia.assignee_id", "=", userId).execute();
        const occurredAt = ctx.now();
        for (const a of assigned) {
          await trx.deleteFrom("issue_assignees").where("id", "=", a.id).execute();
          await appendActivity(ctx, trx, { projectId, userId: actorId, action: "assigned", targetType: "issue", targetId: a.issueId, occurredAt });
        }
        await sql`delete from issue_template_assignees where user_id = ${userId} and template_id in (select id from issue_templates where project_id = ${projectId})`.execute(trx);
        await trx.deleteFrom("project_memberships").where("id", "=", row.id).execute();
      });
    },

    listProjectMembers: async ({ actorId, projectId, roleId, pagination }) => {
      await assertCanReadProject(ctx, projectId, actorId);
      let q = db.selectFrom("project_memberships").selectAll().where("project_id", "=", projectId);
      if (roleId) {
        q = q.where(({ exists, selectFrom }) =>
          exists(selectFrom("project_membership_roles").select("id").whereRef("project_membership_roles.membership_id", "=", "project_memberships.id").where("project_membership_roles.role_id", "=", roleId)),
        );
      }
      const page = await listPage(q, { name: "members", keys: [] }, "id", pagination) as { items: { id: string; project_id: string; user_id: string }[]; nextCursor?: string };
      // batch role rows for the page (no N+1)
      const ids = page.items.map((r) => r.id);
      const roleRows = ids.length
        ? await db.selectFrom("project_membership_roles").select(["membership_id", "role_id"]).where("membership_id", "in", ids).execute()
        : [];
      const byMembership = new Map<string, string[]>();
      for (const rr of roleRows) {
        const list = byMembership.get(rr.membership_id) ?? [];
        list.push(rr.role_id);
        byMembership.set(rr.membership_id, list);
      }
      const items = page.items.map((r) => ProjectMembership.parse({ id: r.id, projectId: r.project_id, userId: r.user_id, roleIds: byMembership.get(r.id) ?? [] }));
      return { items, nextCursor: page.nextCursor };
    },
  };

  return impl;
}
