import { describe, expect, it } from "vitest";
import { ScorecardSchema } from "./scorecard-model.js";

describe("Scorecard response model", () => {
  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-012" })(
    "accepts a 30-day response and rejects an unknown tile status",
    () => {
      const ok = {
        window_days: 30,
        tiles: [{ id: "lead_time", status: "not_measured" }],
        items: { total: 3, merged: 2 },
      };

      expect(ScorecardSchema.safeParse(ok).success).toBe(true);
      expect(
        ScorecardSchema.safeParse({
          ...ok,
          tiles: [{ id: "lead_time", status: "bogus" }],
        }).success,
      ).toBe(false);
    },
  );
});
