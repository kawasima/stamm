import type { KeyScope } from "../schema/index.js";

/**
 * How far a tool reaches, as a project-limited key sees it. Every tool says,
 * so a new one cannot be added without deciding.
 *
 * - `project`: it acts inside projects, and resolves its project (or issue)
 *   through the scope-aware permission layer, or filters its own listing by the
 *   key's projects. A project-limited key may use it.
 * - `workspace`: it reaches past one project (a global or admin write, moving an
 *   issue between projects) or has not been checked. A project-limited key may not.
 */
export type Reach = "project" | "workspace";

/** Whether a key with `scope` may use a tool that is `readOnly` and reaches `reach`. */
export function toolAllowed(scope: KeyScope | undefined, tool: { readOnly: boolean; reach: Reach }): boolean {
  if (!scope) return true;
  if (scope.readOnly && !tool.readOnly) return false;
  if (scope.projectIds && tool.reach !== "project") return false;
  // Not an admin, such a key gets nothing from a write past one project.
  if (scope.permissions && !tool.readOnly && tool.reach !== "project") return false;
  return true;
}

/**
 * Config resources a project-limited key may read: the shared vocabulary an issue
 * is written in, and rows the permission layer narrows to the key's projects.
 * Roles and groups are left out because they describe people across projects.
 */
const PROJECT_SCOPED_RESOURCES: ReadonlySet<string> = new Set([
  "status", "priority", "issue_type", "label", "category", "custom_field", "user",
]);

/** The resources an admin_* tool may serve under `scope`; none means the tool is not offered. */
export function allowedResources(scope: KeyScope | undefined, readOnly: boolean, resources: string[]): string[] {
  if (!scope) return resources;
  if ((scope.readOnly || scope.projectIds || scope.permissions) && !readOnly) return [];
  return scope.projectIds ? resources.filter((r) => PROJECT_SCOPED_RESOURCES.has(r)) : resources;
}
