// The review approved #3135 twice while its sweep listed the files of every earlier pull request again for each fix, #3043 while a repository's own webhook secret could sign events for any person or another repository, and the run feed of #2295, whose floor read had nothing to catch a rejection (2026-11-30). review-implementation now reports work that grows faster than the data it reads as a `cost` gap, a caller who reaches what is not theirs as an `access` gap, and what a failing call leaves behind as a `failure` gap; the whole-diff reviewer and its re-check look for the same three.
import type { FloorMigration } from "../floor-migrations.js";

export const migrate: FloorMigration = async ({ updatePrompt }) => {
  await updatePrompt("review-implementation", "review-implementation.md");
  await updatePrompt("code-review", "code-review.md");
  await updatePrompt("code-review-recheck", "code-review-recheck.md");
};
