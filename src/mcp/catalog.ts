import * as B from "../behavior/index.js";
import type { SimpleTool } from "./registry.js";

const RO = { readOnlyHint: true } as const;
const DESTRUCTIVE = { destructiveHint: true } as const;
const IDEM = { idempotentHint: true } as const;

/**
 * Tools that map 1:1 onto a single behavior contract. Config-resource CRUD
 * (status/priority/label/issue_type/category/role/user/group) is intentionally
 * absent here — it is folded into the generic admin_* tools. Issue satellite
 * setters are absent too — they are folded into the compound issue_update tool.
 *
 * `reach` says whether a project-limited key may use the tool (see Reach). Of
 * those it may not: attachments have not been checked because no such key has
 * needed them, and issue_move crosses projects. The notification tools are open
 * because an inbox is the key user's own and is filtered by the key's projects.
 */
export const SIMPLE_TOOLS: SimpleTool[] = [
  // --- Issue ---
  { name: "issue_get", description: "Get an issue by ID", contract: B.GetIssue, behavior: "getIssue", reach: "project", annotations: RO },
  { name: "issue_get_detail", description: "Get an issue hydrated with its bounded satellites (assignees, labels, watchers, relations, schedule)", contract: B.GetIssueDetail, behavior: "getIssueDetail", reach: "project", annotations: RO },
  { name: "issue_get_by_key", description: "Get an issue by its key (e.g. PROJ-123)", contract: B.GetIssueByKey, behavior: "getIssueByKey", reach: "project", annotations: RO },
  { name: "issue_search", description: "List issues with rich filtering, sorting, and pagination", contract: B.ListIssues, behavior: "listIssues", reach: "project", annotations: RO },
  { name: "issue_children", description: "List child issues (subtasks) of an issue", contract: B.ListChildIssues, behavior: "listChildIssues", reach: "project", annotations: RO },
  { name: "issue_create", description: "Create a new issue. Read the project's Code of Conduct first (project_get) and follow it in the text (can set assignees, labels, milestone, etc. in one call)", contract: B.CreateIssue, behavior: "createIssue", reach: "project" },
  { name: "issue_delete", description: "Delete an issue", contract: B.DeleteIssue, behavior: "deleteIssue", reach: "project", annotations: DESTRUCTIVE },
  { name: "issue_move", description: "Move an issue to a different project", contract: B.MoveIssue, behavior: "moveIssue", reach: "workspace", annotations: IDEM },
  { name: "issue_transition", description: "Transition an issue to a new status (respects workflow rules)", contract: B.TransitionIssueStatus, behavior: "transitionIssueStatus", reach: "project", annotations: IDEM },
  { name: "issue_available_transitions", description: "List the statuses an issue may transition to from its current status", contract: B.GetAvailableTransitions, behavior: "getAvailableTransitions", reach: "project", annotations: RO },
  { name: "issue_change_list", description: "List the status, schedule and estimation changes of all issues in a project, oldest first. Use this instead of reading each issue's history", contract: B.ListIssueChanges, behavior: "listIssueChanges", reach: "project", annotations: RO },
  { name: "issue_history", description: "List an issue's status change history", contract: B.ListIssueStatusHistory, behavior: "listIssueStatusHistory", reach: "project", annotations: RO },
  { name: "issue_schedule_history", description: "List an issue's schedule (start/due date) change history", contract: B.ListIssueScheduleHistory, behavior: "listIssueScheduleHistory", reach: "project", annotations: RO },
  { name: "issue_estimation_history", description: "List an issue's estimation change history", contract: B.ListIssueEstimationHistory, behavior: "listIssueEstimationHistory", reach: "project", annotations: RO },
  { name: "issue_watch", description: "Watch an issue", contract: B.WatchIssue, behavior: "watchIssue", reach: "project", annotations: IDEM },
  { name: "issue_unwatch", description: "Stop watching an issue", contract: B.UnwatchIssue, behavior: "unwatchIssue", reach: "project", annotations: IDEM },
  { name: "issue_watchers", description: "List watchers of an issue", contract: B.ListIssueWatchers, behavior: "listIssueWatchers", reach: "project", annotations: RO },

  // --- Issue relations ---
  { name: "issue_relate", description: "Create a relation between two issues", contract: B.CreateIssueRelation, behavior: "createIssueRelation", reach: "project" },
  { name: "issue_unrelate", description: "Delete a relation between two issues", contract: B.DeleteIssueRelation, behavior: "deleteIssueRelation", reach: "project", annotations: DESTRUCTIVE },
  { name: "issue_relations", description: "List relations for an issue", contract: B.ListIssueRelations, behavior: "listIssueRelations", reach: "project", annotations: RO },

  // --- Comments ---
  { name: "comment_add", description: "Add a comment to an issue. Read the project's Code of Conduct first (project_get) and write the body so it follows it. Write @login to mention a project member; they get an issue.mentioned notification", contract: B.CreateComment, behavior: "createComment", reach: "project" },
  { name: "comment_get", description: "Get a comment by ID", contract: B.GetComment, behavior: "getComment", reach: "project", annotations: RO },
  { name: "comment_update", description: "Edit a comment", contract: B.UpdateComment, behavior: "updateComment", reach: "project", annotations: IDEM },
  { name: "comment_delete", description: "Delete a comment", contract: B.DeleteComment, behavior: "deleteComment", reach: "project", annotations: DESTRUCTIVE },
  { name: "comment_list", description: "List comments, oldest first: of one issue (issueId), or of all issues matching a filter (issues, same as the issue_search filter). Give exactly one of the two. Narrow by author, time written, or text in the body (query); each comment names its issue", contract: B.ListComments, behavior: "listComments", reach: "project", annotations: RO },

  // --- Attachments (metadata/reference only; binary upload is not supported in v1) ---
  { name: "attachment_add", description: "Attach a file reference to an issue (binary upload not supported; pass a stored reference)", contract: B.CreateAttachment, behavior: "createAttachment", reach: "workspace" },
  { name: "attachment_get", description: "Get an attachment by ID", contract: B.GetAttachment, behavior: "getAttachment", reach: "workspace", annotations: RO },
  { name: "attachment_delete", description: "Delete an attachment", contract: B.DeleteAttachment, behavior: "deleteAttachment", reach: "workspace", annotations: DESTRUCTIVE },
  { name: "attachment_list", description: "List attachments on an issue", contract: B.ListAttachments, behavior: "listAttachments", reach: "workspace", annotations: RO },

  // --- Projects ---
  { name: "project_create", description: "Create a project", contract: B.CreateProject, behavior: "createProject", reach: "workspace" },
  { name: "project_get", description: "Get a project by ID", contract: B.GetProject, behavior: "getProject", reach: "project", annotations: RO },
  { name: "project_get_by_identifier", description: "Get a project by its identifier", contract: B.GetProjectByIdentifier, behavior: "getProjectByIdentifier", reach: "project", annotations: RO },
  { name: "project_update", description: "Update a project. codeOfConduct sets the project's Code of Conduct (empty string removes it)", contract: B.UpdateProject, behavior: "updateProject", reach: "workspace", annotations: IDEM },
  { name: "project_delete", description: "Delete a project", contract: B.DeleteProject, behavior: "deleteProject", reach: "workspace", annotations: DESTRUCTIVE },
  { name: "project_list", description: "List projects", contract: B.ListProjects, behavior: "listProjects", reach: "project", annotations: RO },
  { name: "project_archive", description: "Archive a project", contract: B.ArchiveProject, behavior: "archiveProject", reach: "workspace", annotations: IDEM },
  { name: "project_unarchive", description: "Unarchive a project", contract: B.UnarchiveProject, behavior: "unarchiveProject", reach: "workspace", annotations: IDEM },
  { name: "project_set_visibility", description: "Set a project's visibility", contract: B.SetProjectVisibility, behavior: "setProjectVisibility", reach: "workspace", annotations: IDEM },
  { name: "project_set_parent", description: "Set a project's parent", contract: B.SetProjectParent, behavior: "setProjectParent", reach: "workspace", annotations: IDEM },
  { name: "sync_run_list", description: "List the runs of the sync that copies a mirrored project from another issue tracker, latest first. A project that is a mirror says so in project_get (mirror), and is read-only here", contract: B.ListSyncRuns, behavior: "listSyncRuns", reach: "project", annotations: RO },
  { name: "project_members", description: "List members of a project", contract: B.ListProjectMembers, behavior: "listProjectMembers", reach: "project", annotations: RO },
  { name: "project_member_add", description: "Add a member to a project", contract: B.AddProjectMember, behavior: "addProjectMember", reach: "workspace" },
  { name: "project_member_update", description: "Update a project member's roles", contract: B.UpdateProjectMember, behavior: "updateProjectMember", reach: "workspace", annotations: IDEM },
  { name: "project_member_remove", description: "Remove a member from a project", contract: B.RemoveProjectMember, behavior: "removeProjectMember", reach: "workspace", annotations: DESTRUCTIVE },

  // --- Milestones ---
  { name: "milestone_create", description: "Create a milestone", contract: B.CreateMilestone, behavior: "createMilestone", reach: "workspace" },
  { name: "milestone_get", description: "Get a milestone by ID", contract: B.GetMilestone, behavior: "getMilestone", reach: "project", annotations: RO },
  { name: "milestone_update", description: "Update a milestone", contract: B.UpdateMilestone, behavior: "updateMilestone", reach: "workspace", annotations: IDEM },
  { name: "milestone_delete", description: "Delete a milestone", contract: B.DeleteMilestone, behavior: "deleteMilestone", reach: "workspace", annotations: DESTRUCTIVE },
  { name: "milestone_list", description: "List milestones", contract: B.ListMilestones, behavior: "listMilestones", reach: "project", annotations: RO },
  { name: "milestone_close", description: "Close a milestone", contract: B.CloseMilestone, behavior: "closeMilestone", reach: "workspace", annotations: IDEM },
  { name: "milestone_reopen", description: "Reopen a milestone", contract: B.ReopenMilestone, behavior: "reopenMilestone", reach: "workspace", annotations: IDEM },
  { name: "milestone_lock", description: "Lock a milestone", contract: B.LockMilestone, behavior: "lockMilestone", reach: "workspace", annotations: IDEM },
  { name: "milestone_progress", description: "Get a milestone's progress", contract: B.GetMilestoneProgress, behavior: "getMilestoneProgress", reach: "project", annotations: RO },

  // --- Iterations ---
  { name: "iteration_create", description: "Create an iteration", contract: B.CreateIteration, behavior: "createIteration", reach: "workspace" },
  { name: "iteration_get", description: "Get an iteration by ID", contract: B.GetIteration, behavior: "getIteration", reach: "project", annotations: RO },
  { name: "iteration_update", description: "Update an iteration", contract: B.UpdateIteration, behavior: "updateIteration", reach: "workspace", annotations: IDEM },
  { name: "iteration_delete", description: "Delete an iteration", contract: B.DeleteIteration, behavior: "deleteIteration", reach: "workspace", annotations: DESTRUCTIVE },
  { name: "iteration_list", description: "List iterations", contract: B.ListIterations, behavior: "listIterations", reach: "project", annotations: RO },
  { name: "iteration_progress", description: "Get an iteration's progress", contract: B.GetIterationProgress, behavior: "getIterationProgress", reach: "project", annotations: RO },

  // --- Time entries ---
  { name: "time_log", description: "Log a time entry against an issue", contract: B.CreateTimeEntry, behavior: "createTimeEntry", reach: "project" },
  { name: "time_get", description: "Get a time entry by ID", contract: B.GetTimeEntry, behavior: "getTimeEntry", reach: "project", annotations: RO },
  { name: "time_update", description: "Update a time entry", contract: B.UpdateTimeEntry, behavior: "updateTimeEntry", reach: "project", annotations: IDEM },
  { name: "time_delete", description: "Delete a time entry", contract: B.DeleteTimeEntry, behavior: "deleteTimeEntry", reach: "project", annotations: DESTRUCTIVE },
  { name: "time_list", description: "List time entries", contract: B.ListTimeEntries, behavior: "listTimeEntries", reach: "project", annotations: RO },
  { name: "time_summary", description: "Summarize logged time", contract: B.GetTimeSummary, behavior: "getTimeSummary", reach: "project", annotations: RO },

  // --- Activity (canonical timeline; read-only) ---
  { name: "activity_list", description: "List activity-feed entries (newest first), filterable by project, user, action, target, or time range", contract: B.ListActivities, behavior: "listActivities", reach: "project", annotations: RO },
  { name: "activity_follow", description: "What was recorded after a cursor, oldest first, with the cursor to resume from. Without `after`, returns no items and the cursor of now: call it once to start following, then pass the cursor each time. For changes as they happen, stamm-http also serves them as server-sent events on /events", contract: B.ListNewActivity, behavior: "listNewActivity", reach: "project", annotations: RO },
  { name: "activity_get", description: "Get a single activity entry by ID", contract: B.GetActivity, behavior: "getActivity", reach: "project", annotations: RO },

  // --- Draft issues (board items not yet promoted to real issues) ---
  { name: "draft_create", description: "Create a draft issue on a project board", contract: B.CreateDraftIssue, behavior: "createDraftIssue", reach: "workspace" },
  { name: "draft_get", description: "Get a draft issue by ID", contract: B.GetDraftIssue, behavior: "getDraftIssue", reach: "workspace", annotations: RO },
  { name: "draft_update", description: "Update a draft issue", contract: B.UpdateDraftIssue, behavior: "updateDraftIssue", reach: "workspace", annotations: IDEM },
  { name: "draft_delete", description: "Delete a draft issue", contract: B.DeleteDraftIssue, behavior: "deleteDraftIssue", reach: "workspace", annotations: DESTRUCTIVE },
  { name: "draft_list", description: "List draft issues in a project", contract: B.ListDraftIssues, behavior: "listDraftIssues", reach: "workspace", annotations: RO },
  { name: "draft_convert", description: "Promote a draft into a real issue (records the conversion)", contract: B.ConvertDraftToIssue, behavior: "convertDraftToIssue", reach: "workspace" },

  // --- Issue templates ---
  { name: "template_create", description: "Create an issue template", contract: B.CreateIssueTemplate, behavior: "createIssueTemplate", reach: "workspace" },
  { name: "template_get", description: "Get an issue template by ID", contract: B.GetIssueTemplate, behavior: "getIssueTemplate", reach: "project", annotations: RO },
  { name: "template_update", description: "Update an issue template", contract: B.UpdateIssueTemplate, behavior: "updateIssueTemplate", reach: "workspace", annotations: IDEM },
  { name: "template_delete", description: "Delete an issue template", contract: B.DeleteIssueTemplate, behavior: "deleteIssueTemplate", reach: "workspace", annotations: DESTRUCTIVE },
  { name: "template_list", description: "List issue templates in a project", contract: B.ListIssueTemplates, behavior: "listIssueTemplates", reach: "project", annotations: RO },
  { name: "template_instantiate", description: "Build CreateIssue arguments from a template (does not persist)", contract: B.InstantiateTemplate, behavior: "instantiateTemplate", reach: "project", annotations: RO },

  // --- Saved views & board ordering ---
  { name: "view_create", description: "Create a saved view / query", contract: B.CreateProjectView, behavior: "createProjectView", reach: "workspace" },
  { name: "view_get", description: "Get a saved view by ID", contract: B.GetProjectView, behavior: "getProjectView", reach: "workspace", annotations: RO },
  { name: "view_update", description: "Update a saved view", contract: B.UpdateProjectView, behavior: "updateProjectView", reach: "workspace", annotations: IDEM },
  { name: "view_delete", description: "Delete a saved view", contract: B.DeleteProjectView, behavior: "deleteProjectView", reach: "workspace", annotations: DESTRUCTIVE },
  { name: "view_list", description: "List saved views in a project (shared plus the viewer's own private ones)", contract: B.ListProjectViews, behavior: "listProjectViews", reach: "workspace", annotations: RO },
  { name: "board_move", description: "Reorder a card within a board view (provide exactly one of beforeIssueId / afterIssueId / position)", contract: B.MoveIssueOnBoard, behavior: "moveIssueOnBoard", reach: "workspace", annotations: IDEM },
  { name: "board_positions", description: "List card positions for a board view", contract: B.ListBoardPositions, behavior: "listBoardPositions", reach: "workspace", annotations: RO },

  // --- Notifications ---
  { name: "notification_list", description: "List notifications for a user", contract: B.ListNotifications, behavior: "listNotifications", reach: "project", annotations: RO },
  { name: "notification_unread_count", description: "Get the unread notification count for a user", contract: B.GetUnreadNotificationCount, behavior: "getUnreadNotificationCount", reach: "project", annotations: RO },
  { name: "notification_read", description: "Mark a notification as read", contract: B.MarkNotificationRead, behavior: "markNotificationRead", reach: "project", annotations: IDEM },
  { name: "notification_read_all", description: "Mark all of a user's notifications as read", contract: B.MarkAllNotificationsRead, behavior: "markAllNotificationsRead", reach: "project", annotations: IDEM },

  // --- Workflow & default status (status config beyond admin CRUD) ---
  { name: "workflow_list", description: "List the workflow transitions defined for a status set", contract: B.ListWorkflowTransitions, behavior: "listWorkflowTransitions", reach: "project", annotations: RO },
  { name: "workflow_set", description: "Replace the set of allowed workflow transitions", contract: B.SetWorkflowTransitions, behavior: "setWorkflowTransitions", reach: "workspace", annotations: IDEM },
  { name: "status_default_get", description: "Get the default status for a project/type", contract: B.GetDefaultStatus, behavior: "getDefaultStatus", reach: "project", annotations: RO },
  { name: "status_default_set", description: "Set the default status for a project/type", contract: B.SetDefaultStatus, behavior: "setDefaultStatus", reach: "workspace", annotations: IDEM },

  // --- User & group extras ---
  { name: "user_set_status", description: "Set a user's account status (active/locked/...)", contract: B.SetUserStatus, behavior: "setUserStatus", reach: "workspace", annotations: IDEM },
  { name: "user_get_status", description: "Get a user's account status", contract: B.GetUserStatus, behavior: "getUserStatus", reach: "workspace", annotations: RO },
  { name: "group_member_add", description: "Add a user to a group", contract: B.AddGroupMember, behavior: "addGroupMember", reach: "workspace" },
  { name: "group_member_remove", description: "Remove a user from a group", contract: B.RemoveGroupMember, behavior: "removeGroupMember", reach: "workspace", annotations: DESTRUCTIVE },
  { name: "group_members", description: "List members of a group", contract: B.ListGroupMembers, behavior: "listGroupMembers", reach: "workspace", annotations: RO },

  // --- User credentials (JWT signing keys for HTTP auth; admin only) ---
  { name: "user_key_issue", description: "Issue a fresh EdDSA signing keypair for a user; the private key is returned once and never again", contract: B.IssueUserKey, behavior: "issueUserKey", reach: "workspace" },
  { name: "user_key_revoke", description: "Revoke a user's signing key by its key id", contract: B.RevokeUserKey, behavior: "revokeUserKey", reach: "workspace", annotations: DESTRUCTIVE },
  { name: "user_key_list", description: "List a user's credential metadata (no signable key material)", contract: B.ListUserKeys, behavior: "listUserKeys", reach: "workspace", annotations: RO },
];
