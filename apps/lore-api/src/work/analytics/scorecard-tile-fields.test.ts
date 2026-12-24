import { describe, expect, it } from "vitest";
import { ScorecardSchema } from "./scorecard-model.js";

describe("Scorecard tile figures", () => {
  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-009" })(
    "keeps item_count and median and P85 lead-time seconds on a live tile",
    () => {
      const tile = {
        id: "lead_time",
        status: "live",
        value: 12_600,
        item_count: 6,
        median_seconds: 12_600,
        p85_seconds: 36_000,
      };
      const parsed = ScorecardSchema.parse({
        window_days: 30,
        tiles: [tile],
        items: { total: 6, merged: 6 },
      });

      expect(parsed.tiles[0]).toEqual(tile);
    },
  );
});
