/**
 * Kysely `Database` interface: the RAW storage shape (snake_case columns, JSON
 * stored as text, booleans as 0/1). Domain types live in `src/schema/` (Zod);
 * `codec.ts` bridges the two at the boundary (Raoh-style decode/encode). Grows
 * one table-group at a time as domains are implemented.
 */

export interface StatusesTable {
  id: string;
  name: string;
  category: string;
  color: string | null;
  description: string | null;
  sort_order: number;
}

export interface RolesTable {
  id: string;
  name: string;
  description: string | null;
  permissions: string; // JSON text: Permission[]
  issues_visibility: string;
  builtin_kind: string | null;
}

export interface PrioritiesTable {
  id: string;
  name: string;
  color: string | null;
  sort_order: number;
}

export interface LabelsTable {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  color: string;
}

export interface IssueTypesTable {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
  description: string | null;
  kind: string;
  sort_order: number;
}

export interface CategoriesTable {
  id: string;
  project_id: string;
  name: string;
}

export interface UsersTable {
  id: string;
  login: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  language: string;
  kind: string;
}

export interface UserGroupsTable {
  id: string;
  name: string;
  description: string | null;
}

/** Per-user JWT signing credentials. Stores the PUBLIC key only (EdDSA/Ed25519). */
export interface UserCredentialsTable {
  id: string;
  user_id: string;
  key_id: string;
  algorithm: string;
  public_key: string; // JSON text: public JWK
  scope: string; // JSON text: KeyScope ("{}" = unrestricted)
  created_at: string;
  revoked_at: string | null;
}

export interface UserStatusesTable {
  id: string;
  user_id: string;
  status: string;
}

export interface GroupMembershipsTable {
  id: string;
  group_id: string;
  user_id: string;
}

export interface ProjectsTable {
  id: string;
  identifier: string;
  name: string;
  description: string | null;
  code_of_conduct: string | null;
  code_of_conduct_updated_at: string | null;
}

export interface ProjectCategoriesTable {
  id: string;
  project_id: string;
  visibility: string;
  lifecycle: string;
}

export interface ProjectHierarchiesTable {
  id: string;
  parent_project_id: string;
  child_project_id: string;
}

export interface ProjectMembershipsTable {
  id: string;
  project_id: string;
  user_id: string;
}

/** Membership↔role is normalized (not a JSON array) so role-based visibility is expressible in SQL. */
export interface ProjectMembershipRolesTable {
  id: string;
  membership_id: string;
  role_id: string;
}

export interface WorkflowTransitionsTable {
  id: string;
  project_id: string;
  issue_type_id: string;
  from_status_id: string;
  to_status_id: string;
}

export interface DefaultStatusSettingsTable {
  id: string;
  project_id: string;
  issue_type_id: string;
  status_id: string;
}

export interface IssuesTable {
  id: string;
  key: string;
  number: number;
  project_id: string;
  issue_type_id: string;
  priority_id: string;
  status_id: string;
  subject: string;
  description: string | null;
  author_id: string;
  visibility: string;
  custom_fields: string; // JSON text: CustomFieldValue[]
}

export interface IssueStatusChangesTable {
  id: string;
  issue_id: string;
  from_status_id: string | null;
  to_status_id: string;
  user_id: string;
  occurred_at: string;
  seq: number;
}

export interface IssueAssigneesTable { id: string; issue_id: string; assignee_id: string }
export interface IssueLabelsTable { id: string; issue_id: string; label_id: string }
export interface IssueCategoriesTable { id: string; issue_id: string; category_id: string }
export interface IssueMilestonesTable { id: string; issue_id: string; milestone_id: string }
export interface IssueParentsTable { id: string; child_issue_id: string; parent_issue_id: string }
export interface IssueWatchersTable { id: string; issue_id: string; user_id: string }
export interface IssueSchedulesTable { id: string; issue_id: string; start_date: string | null; due_date: string | null }
export interface IssueEstimationsTable { id: string; issue_id: string; estimated_hours: number }
export interface IssueProgressTable { id: string; issue_id: string; done_ratio: number }
export interface IssueIterationsTable { id: string; issue_id: string; iteration_id: string }
export interface IssueRelationsTable {
  id: string;
  issue_id: string;
  related_issue_id: string;
  relation_type: string;
  delay: number | null;
}

export interface CustomFieldDefinitionsTable {
  id: string;
  name: string;
  field_type: string;
  description: string | null;
  is_required: number; // 0/1
  default_value: string | null;
  possible_values: string | null; // JSON text: string[]
  constraints: string; // JSON text: CustomFieldConstraints
  sort_order: number;
  is_filter: number; // 0/1
  is_searchable: number; // 0/1
}

export interface MilestonesTable {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  status: string;
  start_date: string | null;
  due_date: string | null;
  release_date: string | null;
  sort_order: number;
}

export interface IterationsTable {
  id: string;
  project_id: string;
  name: string;
  start_date: string;
  end_date: string;
  sort_order: number;
}

export interface CommentsTable {
  id: string;
  occurred_at: string;
  issue_id: string;
  author_id: string;
  body: string;
  visibility: string;
}

export interface AttachmentsTable {
  id: string;
  occurred_at: string;
  target_type: string;
  target_id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  author_id: string;
  description: string | null;
  storage_key: string;
}

export interface TimeEntriesTable {
  id: string;
  occurred_at: string;
  project_id: string;
  issue_id: string | null;
  user_id: string;
  activity_id: string;
  hours: number;
  spent_on: string;
  comment: string | null;
}

export interface NotificationsTable {
  id: string;
  recipient_id: string;
  event_type: string;
  project_id: string;
  title: string;
  occurred_at: string;
  target_type: string;
  target_id: string;
}

export interface NotificationReadsTable {
  id: string;
  notification_id: string;
  occurred_at: string;
}

export interface ActivityEntriesTable {
  id: string;
  project_id: string;
  user_id: string;
  action: string;
  occurred_at: string;
  target_type: string;
  target_id: string;
}

export interface ActivitySequenceTable {
  /** Generated: the order of recording. */
  seq: import("kysely").Generated<number>;
  activity_id: string;
}

export interface Database {
  statuses: StatusesTable;
  priorities: PrioritiesTable;
  labels: LabelsTable;
  issue_types: IssueTypesTable;
  categories: CategoriesTable;
  roles: RolesTable;
  users: UsersTable;
  user_groups: UserGroupsTable;
  user_credentials: UserCredentialsTable;
  user_statuses: UserStatusesTable;
  group_memberships: GroupMembershipsTable;
  projects: ProjectsTable;
  project_categories: ProjectCategoriesTable;
  project_hierarchies: ProjectHierarchiesTable;
  project_memberships: ProjectMembershipsTable;
  project_membership_roles: ProjectMembershipRolesTable;
  workflow_transitions: WorkflowTransitionsTable;
  default_status_settings: DefaultStatusSettingsTable;
  issues: IssuesTable;
  issue_status_changes: IssueStatusChangesTable;
  issue_assignees: IssueAssigneesTable;
  issue_labels: IssueLabelsTable;
  issue_categories: IssueCategoriesTable;
  issue_milestones: IssueMilestonesTable;
  issue_parents: IssueParentsTable;
  issue_watchers: IssueWatchersTable;
  issue_schedules: IssueSchedulesTable;
  issue_estimations: IssueEstimationsTable;
  issue_progress: IssueProgressTable;
  issue_iterations: IssueIterationsTable;
  issue_relations: IssueRelationsTable;
  comments: CommentsTable;
  attachments: AttachmentsTable;
  custom_field_definitions: CustomFieldDefinitionsTable;
  milestones: MilestonesTable;
  iterations: IterationsTable;
  time_entries: TimeEntriesTable;
  notifications: NotificationsTable;
  notification_reads: NotificationReadsTable;
  activity_entries: ActivityEntriesTable;
  activity_sequence: ActivitySequenceTable;
  draft_issues: DraftIssuesTable;
  draft_conversions: DraftConversionsTable;
  issue_templates: IssueTemplatesTable;
  project_views: ProjectViewsTable;
  issue_board_positions: IssueBoardPositionsTable;
  issue_schedule_changes: IssueScheduleChangesTable;
  issue_estimation_changes: IssueEstimationChangesTable;
  project_mirrors: ProjectMirrorsTable;
  external_issues: ExternalIssuesTable;
  external_comments: ExternalCommentsTable;
  external_users: ExternalUsersTable;
  external_labels: ExternalLabelsTable;
  external_milestones: ExternalMilestonesTable;
  sync_runs: SyncRunsTable;
}

export interface ExternalLabelsTable {
  id: string;
  mirror_id: string;
  label_id: string;
  external_id: string;
}

export interface ExternalMilestonesTable {
  id: string;
  mirror_id: string;
  milestone_id: string;
  external_id: string;
}

export interface IssueScheduleChangesTable {
  id: string;
  issue_id: string;
  user_id: string;
  occurred_at: string;
  from_start_date: string | null;
  to_start_date: string | null;
  from_due_date: string | null;
  to_due_date: string | null;
  seq: number;
}

export interface IssueEstimationChangesTable {
  id: string;
  issue_id: string;
  user_id: string;
  occurred_at: string;
  from_hours: number | null;
  to_hours: number;
  seq: number;
}

export interface DraftIssuesTable {
  id: string;
  project_id: string;
  title: string;
  body: string | null;
  author_id: string;
  sort_order: number;
}

export interface DraftConversionsTable {
  id: string;
  draft_id: string;
  issue_id: string;
  user_id: string;
  occurred_at: string;
}

export interface IssueTemplatesTable {
  id: string;
  project_id: string;
  name: string;
  issue_type_id: string | null;
  title_prefix: string | null;
  description_template: string;
  default_priority_id: string | null;
  default_custom_fields: string | null; // JSON text: CustomFieldValue[]
  sort_order: number;
}

export interface ProjectViewsTable {
  id: string;
  project_id: string;
  owner_id: string;
  name: string;
  layout: string;
  filter: string; // JSON text: IssueFilter
  group_by: string | null;
  sort_by: string | null;
  sort_direction: string;
  columns: string; // JSON text: string[]
  visibility: string;
  sort_order: number;
}

export interface IssueBoardPositionsTable {
  id: string;
  view_id: string;
  issue_id: string;
  position: number;
}

export interface ProjectMirrorsTable { id: string; project_id: string; system: string; source_url: string; sync_user_id: string }
export interface ExternalIssuesTable { id: string; mirror_id: string; issue_id: string; external_id: string; external_key: string; external_url: string }
export interface ExternalCommentsTable { id: string; mirror_id: string; comment_id: string; external_id: string; external_url: string }
export interface ExternalUsersTable { id: string; mirror_id: string; external_login: string; user_id: string }
export interface SyncRunsTable {
  id: string;
  mirror_id: string;
  occurred_at: string;
  outcome: string;
  cursor: string | null;
  report: string; // JSON text: Record<string, number>
  error: string | null;
}
