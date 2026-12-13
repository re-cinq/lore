// The trace reads that start from code, composed per relation from where each relation stands in the repo (domain/utopia/edges/edge-phases.ts): a relation at `edges` is read from the source's edges (trace-utopia-edges.ts), every other one from the statement items (trace-utopia-code.ts). `validated_by` and `violated_by` stand together and never ahead of `covers`, so the outcomes are read from edges only where the coverage is too, or both stay in the items.

import {
  NODE_LEVEL,
  type NodeLevel,
} from "../../../domain/utopia/edges/edge-assumptions.js";
import {
  readsFromEdges,
  type EdgeStates,
} from "../../../domain/utopia/edges/edge-phases.js";
import type {
  LinkedStatement,
  LineSpan,
} from "../../spec-trace/statements-at.js";
import type { CoverageTarget, CoveringTest } from "./trace-port.js";
import {
  firstOfEachText,
  itemCoveredAt,
  itemFirstStatement,
  itemImplementedAt,
  itemValidatedAt,
  utopiaTestsCovering,
  type CodeReads,
} from "./trace-utopia-code.js";
import { itemStatementsOfTestFiles } from "./trace-utopia-code-mixed.js";
import {
  edgeCoveringFilesAt,
  edgeStatementsOfTestFiles,
  edgeTestsCovering,
} from "./trace-utopia-edge-coverage.js";
import type { EdgeTraceReads } from "./trace-utopia-edge-reads.js";
import { edgeImplementedAt, edgeValidatedAt } from "./trace-utopia-edges.js";

/** Which links the code reads follow as edges: a test file's coverage, the tests' outcomes, the statements' code links. */
export interface EdgeReadPlan {
  covers: boolean;
  outcomes: boolean;
  implemented: boolean;
}

export function edgeReadPlanOf(
  states: EdgeStates,
  level: NodeLevel = NODE_LEVEL,
): EdgeReadPlan {
  return {
    covers: readsFromEdges(states, "covers", level),
    outcomes: readsFromEdges(states, "validated_by", level),
    implemented: readsFromEdges(states, "implemented_by", level),
  };
}

export function readsAnyEdge(plan: EdgeReadPlan): boolean {
  return plan.covers || plan.outcomes || plan.implemented;
}

/** A repo's code reads: its plan, its statement items, and its edges, had only when a part reads them. */
export interface ComposedReads {
  plan: EdgeReadPlan;
  itemReads: CodeReads;
  edgeReads(): EdgeTraceReads;
}

/** The statements that reach `span`, each once, in the order validated, implemented, covered, each part from where its relation is read. */
export async function composedStatementsAt(
  reads: ComposedReads,
  span: LineSpan,
): Promise<LinkedStatement[]> {
  return firstOfEachText([
    ...(await validatedPart(reads, span)),
    ...(await implementedPart(reads, span)),
    ...(await coveredPart(reads, span)),
  ]);
}

/** The test files whose runs covered the target, from the coverage edges with each file's first statement, one a test of it that ran the target's file declares, from its outcome edges or its test items; or wholly from the items. */
export function composedTestsCovering(
  { plan, itemReads, edgeReads }: ComposedReads,
  target: CoverageTarget,
): Promise<CoveringTest[]> {
  if (!plan.covers) {
    return utopiaTestsCovering(itemReads, target);
  }

  return plan.outcomes
    ? edgeTestsCovering(edgeReads(), target)
    : edgeTestsCovering(edgeReads(), target, (testFile, tests) =>
        itemFirstStatement(itemReads, testFile, tests),
      );
}

function validatedPart(
  { plan, itemReads, edgeReads }: ComposedReads,
  span: LineSpan,
): Promise<LinkedStatement[]> {
  return plan.outcomes
    ? edgeValidatedAt(edgeReads(), span)
    : itemValidatedAt(itemReads, span);
}

function implementedPart(
  { plan, itemReads, edgeReads }: ComposedReads,
  span: LineSpan,
): Promise<LinkedStatement[]> {
  return plan.implemented
    ? edgeImplementedAt(edgeReads(), span)
    : itemImplementedAt(itemReads, span);
}

/** The covering test files and the tests of each that ran the span from the edges, and those tests' statements from their outcome edges or from the items; or the covering tests and their statements from the items. */
async function coveredPart(
  { plan, itemReads, edgeReads }: ComposedReads,
  span: LineSpan,
): Promise<LinkedStatement[]> {
  if (!plan.covers) {
    return itemCoveredAt(itemReads, span);
  }
  const testFiles = await edgeCoveringFilesAt(edgeReads(), span);

  return plan.outcomes
    ? edgeStatementsOfTestFiles(edgeReads(), testFiles)
    : itemStatementsOfTestFiles(itemReads, testFiles);
}
