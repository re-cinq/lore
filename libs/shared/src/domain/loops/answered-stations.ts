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
/** Where a plan's Create and Refine runs start. */
export const PLAN_ANALYZE = "analyze";
/** Where a plan's Refine pass settles its ask. */
export const PLAN_PASS_END = "plan-pass-end";
/** Where a plan's Validate run starts. */
export const PLAN_VALIDATE_STEP = "validate";
/** Where a plan's Validate pass writes its findings into the plan. */
export const PLAN_FINDINGS = "plan-findings";
/** Where a plan's Prototype run starts. */
export const PLAN_SKETCH = "sketch";
/** Where a plan's Prototype pass settles its ask. */
export const PLAN_SKETCH_PASS_END = "sketch-pass-end";
/** Where a plan's Approve run starts its spec analysis. */
export const PLAN_ANALYSE_SPECS = "analyse-specs";
/** Where a plan's Approve run opens or reuses its spec pull request. */
export const PLAN_OPEN_SPEC_PR = "open-spec-pr";
/** Where a plan waits for its spec pull request to merge. */
export const PLAN_MERGED = "merged";
/** Where a plan's spec pull request review reworks its specs. */
export const PLAN_REWORK = "rework";
/** Where a plan's approval hands the plan back to its people. */
export const PLAN_HANDBACK = "plan-handback";

/** The stations of each line Lore drives, shipped here or by a pack, that Lore answers, or starts a run at, by their name from outside the line: a version of the line from a pack must keep every one (specs/repo-packs FR-RP-23). */
export const ANSWERED_STATIONS: Readonly<Record<string, readonly string[]>> = {
  onboard: [AWAIT_CI],
  "implementation-loop": [AWAIT_CI, AWAIT_PR, SYNC_PR],
  "spec-upkeep": [AWAIT_CI],
  "auto-merge": [AWAIT_MERGE],
  "issue-triage": [TRIAGE_HUMAN_GATE],
  "plan-create": [PLAN_ANALYZE],
  "plan-refine": [PLAN_ANALYZE, PLAN_PASS_END],
  "plan-validate": [PLAN_VALIDATE_STEP, PLAN_FINDINGS],
  "plan-prototype": [PLAN_SKETCH, PLAN_SKETCH_PASS_END],
  "plan-approve": [
    PLAN_ANALYSE_SPECS,
    PLAN_OPEN_SPEC_PR,
    PLAN_MERGED,
    PLAN_REWORK,
    PLAN_HANDBACK,
  ],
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
