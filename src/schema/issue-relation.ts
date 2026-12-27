import { z } from "zod";
import { Id, Resource } from "./common.js";

export const IssueRelationType = z.enum([
  "relates_to",
  "duplicates",
  "duplicated_by",
  "blocks",
  "blocked_by",
  "precedes",
  "follows",
  "copied_from",
  "copied_to",
]);

export const IssueRelation = Resource.extend({
  issueId: Id,
  relatedIssueId: Id,
  relationType: IssueRelationType,
  /** Days between one ending and the other starting, for precedes / follows: ten years either way at most. */
  delay: z.number().int().min(-3650).max(3650).optional(),
});

export type IssueRelationType = z.infer<typeof IssueRelationType>;
export type IssueRelation = z.infer<typeof IssueRelation>;
