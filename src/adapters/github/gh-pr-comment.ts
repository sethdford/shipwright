/** One comment on a pull request, as `gh api` prints it for the steward, and as the steward reads it. */
import { z } from "zod";
import type { PrComment } from "../../contexts/delivery";

export const Comment = z.object({
  id: z.number(),
  login: z.string(),
  association: z.string(),
  body: z.string().nullable(),
  at: z.string().nullable(),
  path: z.string().nullable().optional(),
  line: z.number().nullable().optional(),
  position: z.number().nullable().optional(),
  replyTo: z.number().nullable().optional(),
  state: z.string().nullable().optional(),
  type: z.string().nullable().optional(),
  subject: z.string().nullable().optional(),
});
type Comment = z.infer<typeof Comment>;

export function toComment(kind: PrComment["kind"], c: Comment): PrComment {
  return {
    id: c.id,
    kind,
    author: c.login,
    association: c.association,
    body: c.body ?? "",
    path: c.path ?? null,
    line: c.line ?? null,
    inReplyTo: c.replyTo ?? null,
    // A line comment whose diff position is gone points at code that has changed since. File-level
    // comments (subject_type "file") never have a position.
    outdated: kind === "inline" && c.subject !== "file" && (c.position ?? null) === null,
    reviewState: c.state ?? null,
    createdAt: c.at ?? "",
    isBot: c.type === "Bot",
  };
}
