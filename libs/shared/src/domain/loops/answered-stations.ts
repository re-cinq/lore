/** The per-push wait of a line that opens a pull request: the pr-ready-check sweep answers it from CI. */
export const AWAIT_CI = "await-ci";
/** The implementation loop's end-of-line wait: the pr-ready-check sweep answers it from CI and the review threads. */
export const AWAIT_PR = "await-pr";
/** The auto-merge loop's wait: the pr-ready-check sweep answers it. */
export const AWAIT_MERGE = "await-merge";
/** Where an upkeep run of the implementation loop starts. */
export const SYNC_PR = "sync-pr";
/** Where issue triage waits for a person: the issue's own events answer it. */
export const TRIAGE_HUMAN_GATE = "human-gate";
/** Where a plan waits for its approval. */
export const PLAN_AUTHOR = "author";
/** Where a plan waits for its spec pull request to merge. */
export const PLAN_MERGED = "merged";
/** Where a plan's Prototype run starts. */
export const PLAN_SKETCH = "sketch";

/** The stations of each shipped line that Lore answers, or starts a run at, by their name from outside the line: a repository's own version of the line must keep every one (specs/repo-packs FR-RP-23). */
export const ANSWERED_STATIONS: Readonly<Record<string, readonly string[]>> = {
  onboard: [AWAIT_CI],
  "implementation-loop": [AWAIT_CI, AWAIT_PR, SYNC_PR],
  "spec-upkeep": [AWAIT_CI],
  "auto-merge": [AWAIT_MERGE],
  "issue-triage": [TRIAGE_HUMAN_GATE],
  "feature-planning": [PLAN_AUTHOR, PLAN_MERGED, PLAN_SKETCH],
};

/** The stations Lore answers by name for the line that the given node ids leave out. */
export function missingAnsweredStations(
  line: string,
  nodeIds: readonly string[],
): string[] {
  return (ANSWERED_STATIONS[line] ?? []).filter(
    (station) => !nodeIds.includes(station),
  );
}
