// Judges whether a pull request's head is ready to merge, for the implementation-loop check and the slot a waiting run holds (specs/implementation-loop FR17).
import type { CiConclusion } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";

/** What the head is judged on: the same reads upkeep and the sweep make of a settled pull request. */
export interface HeadFacts {
  /** The repository's own checks on the commit CI judged (`ciJudgedSha`), Lore's checks left out: a skipped job is no failure, and the loop's own check is not waited on by itself. */
  ci: CiConclusion;
  /** Whether the default branch has ever had checks: a repository with none is green with none. */
  hasCiHistory: boolean;
  /** Lore's verdict from its `lore/code-review` check. */
  review: "approved" | "changes_requested" | "none";
  /** People's open threads and body reviews the loop has still to handle. */
  peopleWaiting: number;
}

/** Ready to merge: the build is green (or the repository has none), Lore's review asked for no changes, and no person is waiting on the loop. */
export function headReady(facts: HeadFacts): boolean {
  const built =
    facts.ci === "success" || (facts.ci === "none" && !facts.hasCiHistory);

  return (
    built && facts.review !== "changes_requested" && facts.peopleWaiting === 0
  );
}

export const READY_TO_MERGE = {
  status: "completed",
  conclusion: "success",
  title: "Ready to merge",
  summary:
    "Waiting for the merge at `await-pr`. Lore keeps the pull request current until it merges.",
} as const;
