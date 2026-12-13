// The trace reads that start from code, answered from the source's edges read by name (re-cinq/utopia RC-055) once the links are edges at the `file-lines` node level: from a source file to the statements that reach a span of it, through the test declared in it, the code link citing it, and the tests whose runs covered it (trace-utopia-edge-coverage.ts). Two reads answer a file: its own edges, then the edges of each test file that covered the span. Each end is resolved as trace-utopia-edge-reads.ts says: a statement by its reference, a hashed code link at its definition's current line, which alone reads the file's `code:` items. No `.lines` item and no coverage index is read.

import type {
  LinkedStatement,
  LineSpan,
} from "../../spec-trace/statements-at.js";
import { firstOfEachText } from "./trace-utopia-code.js";
import {
  edgeCoveringFilesAt,
  edgeStatementsOfTestFiles,
} from "./trace-utopia-edge-coverage.js";
import {
  edgesMeeting,
  isOutcome,
  statementsOf,
  type EdgeTraceReads,
} from "./trace-utopia-edge-reads.js";

export type { EdgeTraceReads } from "./trace-utopia-edge-reads.js";

/** The statements that reach `span`, each once, in the order validated, implemented, covered, as the graph reads order them. */
export async function edgeStatementsAt(
  reads: EdgeTraceReads,
  span: LineSpan,
): Promise<LinkedStatement[]> {
  return firstOfEachText([
    ...(await edgeValidatedAt(reads, span)),
    ...(await edgeImplementedAt(reads, span)),
    ...(await edgeStatementsOfTestFiles(
      reads,
      await edgeCoveringFilesAt(reads, span),
    )),
  ]);
}

/** The statements whose outcome edges meet the span: a test declared in it validates or violates them. */
export async function edgeValidatedAt(
  reads: EdgeTraceReads,
  span: LineSpan,
): Promise<LinkedStatement[]> {
  const edges = await edgesMeeting(reads, span, isOutcome);

  return statementsOf(reads, edges, "validated");
}

/** The statements whose code link cites a line in the span: the line its definition stands on now for a link that cites it by hash, the line stored otherwise. */
export async function edgeImplementedAt(
  reads: EdgeTraceReads,
  span: LineSpan,
): Promise<LinkedStatement[]> {
  const edges = await edgesMeeting(
    reads,
    span,
    (edge) => edge.predicate === "implemented_by",
  );

  return statementsOf(reads, edges, "implemented");
}
