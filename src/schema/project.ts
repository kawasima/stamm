import { z } from "zod";
import { Id, Resource, Slug } from "./common.js";
import { MirrorInfo } from "./mirror.js";

export const Project = Resource.extend({
  identifier: Slug,
  name: z.string().min(1).max(200),
  description: z.string().max(5000).optional(),
  /**
   * The project's Code of Conduct, as free text. stamm stores and delivers it;
   * what it says is the project's own decision.
   */
  codeOfConduct: z.string().max(20000).optional(),
  codeOfConductUpdatedAt: z.string().optional(),
});

/** A project as a reader gets it: with what it mirrors, when it is a copy of a project elsewhere. */
export const ProjectSeen = Project.extend({
  /** Present when the project is read-only here and changed in another system. */
  mirror: MirrorInfo.optional(),
});

export const ProjectHierarchy = Resource.extend({
  parentProjectId: Id,
  childProjectId: Id,
});

export const ProjectVisibility = z.enum(["public", "private"]);
export const ProjectLifecycle = z.enum(["active", "archived"]);

export const ProjectCategory = Resource.extend({
  projectId: Id,
  visibility: ProjectVisibility,
  lifecycle: ProjectLifecycle.default("active"),
});

export type Project = z.infer<typeof Project>;
export type ProjectSeen = z.infer<typeof ProjectSeen>;
export type ProjectHierarchy = z.infer<typeof ProjectHierarchy>;
export type ProjectVisibility = z.infer<typeof ProjectVisibility>;
export type ProjectLifecycle = z.infer<typeof ProjectLifecycle>;
export type ProjectCategory = z.infer<typeof ProjectCategory>;
