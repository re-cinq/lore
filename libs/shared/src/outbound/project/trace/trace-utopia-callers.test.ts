import { describe, it, expect } from "vitest";
import { codeFileItems } from "../../../domain/utopia/test-coverage/code-statements.js";
import { utopiaCallers } from "./trace-utopia-callers.js";
import { UtopiaCodeGraph } from "./utopia-code-graph.js";

const definition = (
  name: string,
  lines: [number, number],
  more: { container?: string; calls?: string[] } = {},
) => ({
  name,
  kind: more.container ? ("method" as const) : ("function" as const),
  exported: true,
  anchorHash: null,
  extends: [],
  implements: [],
  startLine: lines[0],
  endLine: lines[1],
  calls: more.calls ?? [],
  ...(more.container ? { container: more.container } : {}),
});

const [clockItem] = codeFileItems({
  repo: "o/r",
  path: "src/clock.ts",
  symbols: [
    definition("Runner", [1, 9]),
    definition("Runner.step", [3, 5], { container: "Runner", calls: ["tick"] }),
    definition("Clock", [11, 19]),
    definition("Clock.step", [13, 15], { container: "Clock" }),
    definition("tick", [21, 24]),
  ],
  imports: [],
});

const NODES: Record<string, string> = {
  runner: "o/r:src/clock.ts#Runner",
  step: "o/r:src/clock.ts#Runner.step",
  tick: "o/r:src/clock.ts#tick",
};

const node = (id: string) => ({
  id,
  name: NODES[id],
  typeKey: "code_definition",
  typeLabel: "CodeDefinition",
  degree: 1,
});

const BY_NAME: Record<string, string[]> = {
  Runner: ["runner"],
  [NODES.step]: ["step"],
};

const graph = new UtopiaCodeGraph(
  "o/r",
  { kbId: "kb-1", sourceId: "src-cov" },
  {
    records: { itemIds: async () => [clockItem.externalId] },
    reads: {
      documentByExternalId: async () => ({
        id: "i1",
        externalId: clockItem.externalId,
        filename: clockItem.externalId,
        status: "ready",
        docTime: null,
        version: 1,
        content: JSON.stringify({ e: clockItem.e, s: clockItem.s }),
      }),
    },
    graph: {
      entitiesByName: async (_kb, name) => (BY_NAME[name] ?? []).map(node),
      entityDetail: async (_kb, id) =>
        id === "step"
          ? {
              entity: node("step"),
              facts: [
                {
                  id: "f1",
                  direction: "out" as const,
                  predicate: "references",
                  otherId: "tick",
                  otherName: NODES.tick,
                  otherType: "CodeDefinition",
                  value: null,
                  recordedAt: "2026-11-25T08:00:00Z",
                  documentIds: [],
                  qualifiers: [],
                },
              ],
            }
          : null,
    },
  },
);

describe("utopiaCallers", () => {
  it("finds Runner.step, which has no step alias beside Clock.step, through its class Runner, and reads tick as what it calls", async () => {
    expect(await utopiaCallers(graph, "Runner.step", "callees")).toEqual([
      { filePath: "src/clock.ts", symbol: "tick", startLine: 21 },
    ]);
  });
});
