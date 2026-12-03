// Ten shipped prompts named `main` as the branch to fetch, merge, rebase onto or diff against, so on a repository whose default branch has another name an agent brought its branch up to date with, or read its change against, a branch that is not the pull request's base; where such a repository also has a `main`, the commands succeeded on it without a word (2026-12-03). Each prompt now has the agent find the default branch first, from `refs/remotes/origin/HEAD` and, when that is unset, from `git remote show origin`, and every command names it as `<DEFAULT>` instead of `main`; loop-sync, which already looked the name up, wrote its commands with `main` and is rewritten the same way.
import type { FloorMigration } from "../floor-migrations.js";

export const migrate: FloorMigration = async ({ updatePrompt }) => {
  await updatePrompt("onboard-fix-ci", "onboard-fix-ci.md");
  await updatePrompt("loop-dod", "loop-dod.md");
  await updatePrompt("loop-tdd-round", "loop-tdd-round.md");
  await updatePrompt("loop-test-review", "loop-test-review.md");
  await updatePrompt("loop-fix-ci", "loop-fix-ci.md");
  await updatePrompt("loop-sync", "loop-sync.md");
  await updatePrompt("spec-draft", "spec-draft.md");
  await updatePrompt("spec-rework", "spec-rework.md");
  await updatePrompt("code-review", "code-review.md");
  await updatePrompt("code-review-recheck", "code-review-recheck.md");
};
