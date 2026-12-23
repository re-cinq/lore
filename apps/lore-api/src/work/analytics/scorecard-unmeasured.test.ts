import { describe, expect, it } from "vitest";
import { ScorecardTileSchema } from "./scorecard-model.js";
import { NOT_MEASURED_TILES } from "./scorecard-unmeasured.js";

describe("Scorecard not_measured tiles", () => {
  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-015" })(
    "lists eleven not_measured tiles, each with a plain-words reason and no count",
    () => {
      const summary = NOT_MEASURED_TILES.map((tile) => ({
        id: tile.id,
        status: tile.status,
        hasReason: (tile.reason ?? "").length > 0,
        hasCount: "value" in tile || "count" in tile,
        valid: ScorecardTileSchema.safeParse(tile).success,
      }));

      expect(summary.map((s) => s.id)).toEqual([
        "plan_gate",
        "spec_gate",
        "security_gate",
        "straight_through",
        "pr_closed_unmerged",
        "human_commit_loop_branch",
        "parked_ticket_answered",
        "ticket_edited_after_queued",
        "context_eval",
        "idea_to_ticket_queued",
        "merge_to_deploy",
      ]);
      expect(
        summary.every(
          (s) =>
            s.status === "not_measured" &&
            s.hasReason &&
            !s.hasCount &&
            s.valid,
        ),
      ).toBe(true);
    },
  );
});
