// What one test file writes as edges, and what that leaves in its statement items, by where each relation stands (edges/edge-phases.ts) and the node level (edges/edge-assumptions.ts). Its sets: one per covered file (coverage-edge-sets.ts), and one with its tests' outcomes, `<statement> validated_by <test>` or `violated_by` as each test last ran, which a file-to-file edge has no other way to carry; at `file-lines` each end carries its reference, the statement's name and the test's name, beside its lines. A relation in either phase leaves the items; a set past one request keeps what it says in the items and is counted.

import type { CoveredChunk } from "../../test-report.js";
import type { Fragment, KeyedPart } from "../fragments.js";
import {
  edgeOf,
  edgeNodes,
  type EdgeNodes,
  type EdgeRelation,
  type StatementPlace,
  type TestPlace,
} from "../edges/edge-assumptions.js";
import {
  leftOutOfItems,
  NO_EDGE_PHASES,
  writtenAsEdges,
  type EdgePhases,
} from "../edges/edge-phases.js";
import { edgePlanOf, type EdgePlan } from "../edges/edge-plan.js";
import {
  edgeSetOf,
  type EdgeLimits,
  type EdgeSet,
  setKeyPart,
} from "../edges/edge-sets.js";
import { coverageSets, type FileCoverage } from "./coverage-edge-sets.js";

/** The parts a test's items pack after its head. */
export type CoversOf = (
  test: string,
  covered: CoveredChunk[],
) => KeyedPart<Fragment>[];

/** Where a test file's relations go; by default every one stays in its statement items, as before the edge route. */
export interface TestReportShape {
  phases?: EdgePhases;
  limits?: EdgeLimits;
  nodes?: EdgeNodes;
}

/** One test's last outcome and the statements its anchors name. */
export interface TestOutcome {
  test: TestPlace;
  passed: boolean;
  statements: StatementPlace[];
}

/** What a test file's edges are built from. */
export interface EdgeSources {
  coverage: FileCoverage;
  outcomes(): TestOutcome[];
  coversOf: CoversOf;
}

/** What stays in the file's items: the cover parts, whether a relation is left out, whether the tests' head items and `.lines` items are pushed at all, and whether a `.lines` item carries the ranges the test covered or only where the test stands. */
export interface ItemsShape {
  covers: CoversOf;
  leftOut(relation: EdgeRelation): boolean;
  heads: boolean;
  lines: boolean;
  ranges: boolean;
}

export interface TestFileEdges {
  plan(): EdgePlan;
  items(): ItemsShape;
}

const OUTCOME_RELATIONS: readonly EdgeRelation[] = [
  "validated_by",
  "violated_by",
];

/** `test:<test file>#outcome`, beside the file's coverage sets under its `test:` prefix. */
export function outcomeSetKey(testPath: string): string {
  return `test:${setKeyPart(testPath)}#outcome`;
}

export function testFileEdges(
  sources: EdgeSources,
  shape: TestReportShape = {},
): TestFileEdges {
  const phases = shape.phases ?? NO_EDGE_PHASES;
  const nodes = shape.nodes ?? edgeNodes();
  const plan = once(() =>
    edgePlanOf(fileSets(sources, phases, nodes), shape.limits),
  );

  return {
    plan,
    items: () => itemsShape(sources, { phases, nodes, plan: plan() }),
  };
}

function fileSets(
  sources: EdgeSources,
  phases: EdgePhases,
  nodes: EdgeNodes,
): EdgeSet[] {
  const coverage = writtenAsEdges(phases, "covers")
    ? coverageSets(sources.coverage, nodes)
    : [];
  const outcome = outcomeSet(sources, phases, nodes);

  return [...coverage, outcome].filter((set) => set.edges.length > 0);
}

function outcomeSet(
  sources: EdgeSources,
  phases: EdgePhases,
  nodes: EdgeNodes,
): EdgeSet {
  const asEdges = (relation: EdgeRelation) => writtenAsEdges(phases, relation);
  const edges = OUTCOME_RELATIONS.some(asEdges)
    ? sources.outcomes().flatMap(({ test, passed, statements }) => {
        const relation = passed ? "validated_by" : "violated_by";

        return asEdges(relation)
          ? statements.map((statement) =>
              edgeOf(nodes.statement(statement), relation, nodes.test(test)),
            )
          : [];
      })
    : [];

  return edgeSetOf(outcomeSetKey(sources.coverage.testPath), edges);
}

function itemsShape(sources: EdgeSources, setup: ShapeSetup): ItemsShape {
  const leftOut = (relation: EdgeRelation) =>
    leftOutOfItems(setup.phases, relation);
  const coversOut = leftOutOfItems(setup.phases, "covers");
  const byFile = setup.nodes.level === "file-lines";
  const allOut = HEAD_RELATIONS.every(leftOut);

  // While the outcomes stay in the items, a read of the tests declared in a span takes their lines from the `.lines` items, so those stay; the ranges leave with `covers`.
  return {
    covers: coversOut ? () => [] : sources.coversOf,
    leftOut,
    heads: !(byFile && allOut),
    lines: !(byFile && allOut),
    ranges: !(byFile && coversOut),
  };
}

interface ShapeSetup {
  phases: EdgePhases;
  nodes: EdgeNodes;
  plan: EdgePlan;
}

/** The relations a test item carries besides its attributes: with all of them moved, at the file-lines level, it has nothing an edge does not hold. */
const HEAD_RELATIONS: readonly EdgeRelation[] = [
  "covers",
  ...OUTCOME_RELATIONS,
];

function once<T>(make: () => T): () => T {
  let made: { value: T } | undefined;

  return () => (made ??= { value: make() }).value;
}
