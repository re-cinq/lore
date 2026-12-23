import type { ScorecardTile } from "./scorecard-model.js";

const TOTALS_ONLY =
  "The factory counts these only as totals with no list of items, so there is nothing to count here.";
const NOT_YET = "Lore does not measure them yet.";

const tile = (id: string, reason: string): ScorecardTile => ({
  id,
  status: "not_measured",
  reason,
});

/** Tiles with no per-item records: shown as `not measured` with a reason and no count. */
export const NOT_MEASURED_TILES: readonly ScorecardTile[] = [
  tile(
    "plan_gate",
    "Lore does not record whether a plan was approved first time.",
  ),
  tile(
    "spec_gate",
    "Lore does not record whether the spec writer stopped for a person.",
  ),
  tile(
    "security_gate",
    "No security scanner is chosen, so the first-push result is not recorded.",
  ),
  tile("straight_through", "Straight-through needs all four gates."),
  tile("pr_closed_unmerged", TOTALS_ONLY),
  tile("human_commit_loop_branch", TOTALS_ONLY),
  tile("parked_ticket_answered", TOTALS_ONLY),
  tile("ticket_edited_after_queued", TOTALS_ONLY),
  tile(
    "context_eval",
    "Context-eval results are kept per document, not by time window.",
  ),
  tile("idea_to_ticket_queued", NOT_YET),
  tile("merge_to_deploy", NOT_YET),
];
