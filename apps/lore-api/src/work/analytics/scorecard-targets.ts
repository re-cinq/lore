import type { ScorecardTile } from "./scorecard-model.js";

type GivenTarget = { target: string; definition?: string };

const OVER_EIGHTY_PERCENT = "> 80%";

const gate = (target: string, definition: string): GivenTarget => ({
  target,
  definition,
});

/** Targets and gate definitions as the plan gives them; never computed from data. */
export const GIVEN_TARGETS: Readonly<Record<string, GivenTarget>> = {
  plan_gate: gate(
    OVER_EIGHTY_PERCENT,
    "Plans approved without a validate finding left to fix and without being reopened.",
  ),
  spec_gate: gate(
    OVER_EIGHTY_PERCENT,
    "Spec pull requests merged without the spec writer stopping for a person and without a request for changes.",
  ),
  quality: gate(
    "> 70%",
    "Merged loop tickets that passed first time: one run, no test-review send-back, no CI fix, no review fix, no request for changes.",
  ),
  security_gate: gate(
    OVER_EIGHTY_PERCENT,
    "Merged loop pull requests whose security checks were green on the first push.",
  ),
  straight_through: { target: ">= 40%" },
  lead_time: { target: "1 week, idea to production" },
};

/** The tile with its given target and definition; a tile outside the table comes back unchanged. */
export function withGivenTarget(tile: ScorecardTile): ScorecardTile {
  const given = Object.hasOwn(GIVEN_TARGETS, tile.id)
    ? GIVEN_TARGETS[tile.id]
    : undefined;

  return given ? { ...tile, ...given } : tile;
}
