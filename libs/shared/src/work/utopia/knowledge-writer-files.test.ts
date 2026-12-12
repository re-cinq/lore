import { describe, it, expect } from "vitest";
import { testFileWrites } from "./knowledge-writer-files.js";
import { parseEdgePhases } from "../../domain/utopia/edges/edge-phases.js";
import type { EdgeSetRequest } from "../../domain/utopia/edges/edge-sets.js";
import type { PushItem } from "../../domain/utopia/statements.js";

const report = {
  tests: [{ id: "a1", name: "adds", file: "src/a.test.ts", startLine: 3 }],
  results: [
    {
      id: "a1",
      passed: true,
      covered: [{ file: "src/add.ts", startLine: 1, endLine: 4 }],
    },
  ],
};

describe("a knowledge layer's write of a test file", () => {
  it("writes the file's coverage as edge sets when the deps move covers, as the report mirror does", async () => {
    const steps: string[] = [];
    const rows = new Map<string, string[]>();
    const [write] = testFileWrites(report, ["test:src/a.test.ts"]);

    await write.run(
      {
        push: async (pushed: PushItem) => {
          steps.push(`item ${pushed.externalId}`);

          return { action: "created" };
        },
        ledger: {
          pushedFor: async (key) => rows.get(key) ?? [],
          record: async (key, ids) => {
            rows.set(key, ids);
          },
        },
        sweepMissing: async () => {},
        edges: {
          phases: parseEdgePhases("covers:edges"),
          putEdgeSet: async (request: EdgeSetRequest) => {
            steps.push(`put ${request.set}`);

            return { result: "created" };
          },
          deleteEdgeSet: async () => ({ result: "created" }),
        },
      },
      "re-cinq/lore",
    );

    expect(steps).toEqual([
      "item test:src/a.test.ts#l3",
      "item test:src/a.test.ts#l3.lines",
      "put test:src/a.test.ts>src/add.ts",
    ]);
  });
});
