import { describe, expect, it } from "vitest";
import { qualityGateOf, type QualityReads } from "./scorecard-quality.js";

interface Scene {
  runs: Record<string, string[]>;
  visits?: Record<
    string,
    { nodeId: string; report: { outcome: string } | null }[]
  >;
  reviews?: Record<number, string[]>;
}

function readsOf(scene: Scene): QualityReads {
  return {
    runs: {
      every: async ({ subject }: { subject?: string }) =>
        (scene.runs[subject ?? ""] ?? []).map((id) => ({ id })),
      visits: async (id: string) => scene.visits?.[id] ?? [],
    },
    pulls: {
      listReviews: async (pr: number) =>
        (scene.reviews?.[pr] ?? []).map((state) => ({ state })),
    },
  } as unknown as QualityReads;
}

const ticket = (n: number) => ({ issueNumber: n, prNumber: n + 100 });

describe("Quality gate classification", () => {
  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-032" })(
    "marks each ticket first-time-pass by the factory rule and records why",
    async () => {
      const scene: Scene = {
        runs: {
          "backlog:ticket-1": ["r1"],
          "backlog:ticket-2": ["r2", "r2b"],
          "backlog:ticket-3": ["r3"],
          "backlog:ticket-4": ["r4"],
          "backlog:ticket-5": ["r5"],
          "backlog:ticket-6": ["r6"],
        },
        visits: {
          r3: [{ nodeId: "fix-ci", report: null }],
          r4: [{ nodeId: "fix-review", report: null }],
          r6: [{ nodeId: "test-review", report: { outcome: "approved" } }],
        },
        reviews: { 105: ["CHANGES_REQUESTED"] },
      };
      const gate = await qualityGateOf(
        readsOf(scene),
        [1, 2, 3, 4, 5, 6, 7].map(ticket),
      );

      expect(gate.passed).toBe(2);
      expect(gate.items.map((i) => [i.issueNumber, i.reasons])).toEqual([
        [1, ["clean"]],
        [2, ["extra_run"]],
        [3, ["ci_fix"]],
        [4, ["review_fix"]],
        [5, ["changes_requested"]],
        [6, ["clean"]],
      ]);
    },
  );
});
