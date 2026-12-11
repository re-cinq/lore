import type { IssueRef } from "@re-cinq/lore-shared";
import { z } from "zod";
import { IssueRefSchema } from "../repos/station-write-routes.js";

/** `detail=true` opts in to the richer answer: a client of an earlier release refuses a field it does not know, so the default answer never carries one. */
export const detailFlag = z
  .literal("true")
  .transform(() => true)
  .optional();

export const IssueListRowSchema = IssueRefSchema.extend({
  body: z.string().nullable().optional(),
  author: z.string().nullable().optional(),
});

export type IssueListRow = z.infer<typeof IssueListRowSchema>;

/** The row as it always was, minus the fields only `detail=true` asks for. */
export function listedRowOf(issue: IssueRef) {
  const { author: _unasked, pullRequest: _pull, ...row } = issue;

  return row;
}

export function detailedRowOf(issue: IssueRef) {
  return {
    ...listedRowOf(issue),
    body: issue.body ?? null,
    author: issue.author ?? null,
  };
}

export function listedRowsOf(issues: IssueRef[]): IssueListRow[] {
  return issues.map(listedRowOf);
}

export function detailedRowsOf(issues: IssueRef[]): IssueListRow[] {
  return issues.map(detailedRowOf);
}
