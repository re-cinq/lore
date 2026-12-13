// The covered part of a span whose covering test files come from edges while the tests' outcomes stay in the statement items (trace-utopia-composed.ts).

import type { LinkedStatement } from "../../spec-trace/statements-at.js";
import {
  isCoveringTest,
  type CoveringFile,
} from "./trace-utopia-covering-tests.js";
import type { Neighbour } from "./utopia-code-neighbours.js";
import {
  fileEntity,
  statementsValidating,
  type CodeReads,
} from "./trace-utopia-code.js";
import type { UtopiaCodeGraph } from "./utopia-code-graph.js";

/** The statements the covering tests of the test files validate or violate, among the tests each file still contains: the tests whose own edges covered the span, or every test of a file whose edges name none. The covered part of a span whose covering test files come from edges while the outcomes stay in the items. */
export async function itemStatementsOfTestFiles(
  reads: CodeReads,
  files: readonly CoveringFile[],
): Promise<LinkedStatement[]> {
  const tests = await Promise.all(
    files.map(async ({ testFile, tests: meant }) => {
      const file = await fileEntity(reads.graph, testFile);
      const standing = file
        ? await standingTests(reads.graph, file, testFile)
        : [];

      return standing.filter((test) => isCoveringTest(meant, test.name));
    }),
  );

  return statementsValidating(reads, tests.flat(), "covered");
}

/** The tests the file contains that its `test:` items still name: a test the file no longer has is passed over, though the graph may still hold its facts. A test's `.lines` item is no proof, as a runner may give no line for it. */
async function standingTests(
  graph: UtopiaCodeGraph,
  file: Neighbour,
  path: string,
): Promise<Neighbour[]> {
  const [names, contained] = await Promise.all([
    graph.testNames(path),
    graph.neighbours(file.id, "contains", "out"),
  ]);
  const standing = new Set(names.map((name) => name.toLowerCase()));

  return contained.filter((test) => standing.has(test.name.toLowerCase()));
}
