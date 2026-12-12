// A test report with the spec statements its anchors name: each anchor resolved against its spec as it stood at the report's commit, each spec segmented once.

import type { SpecAnchor } from "../../spec-trace/spec-anchor.js";
import { segmentStatements, statementLineSpans } from "../../spec-segment.js";
import type { LineSpanOf } from "../../spec-sentence-lines.js";
import type { KnowledgeTestReport } from "../../knowledge-items.js";
import { statementNames } from "../names.js";
import type { StatementPlace } from "../edges/edge-assumptions.js";

export interface TestReportInput extends KnowledgeTestReport {
  repo: string;
}

/** A report with the statement each of its anchors names, and where it stands. */
export interface ReportContext extends TestReportInput {
  statementOf(anchor: SpecAnchor): string | null;
  placeOf(anchor: SpecAnchor): StatementPlace | null;
}

export function reportContextOf(input: TestReportInput): ReportContext {
  const spans = onceEach((path: string, markdown: string) =>
    statementLineSpans(markdown),
  );
  const named = onceEach((path: string, markdown: string) =>
    statementNames(input.repo, path, segmentStatements(markdown)),
  );
  const statementOf = (anchor: SpecAnchor) => {
    const markdown = input.specs?.get(anchor.specPath);

    return markdown === undefined
      ? null
      : (named(anchor.specPath, markdown).get(anchor.ordinal) ?? null);
  };

  return {
    ...input,
    statementOf,
    placeOf: placeReader(input, spans, statementOf),
  };
}

/** Where the statement an anchor names stands in its spec: the lines `statementLineSpans` gives it. */
function placeReader(
  input: TestReportInput,
  spansOf: (path: string, markdown: string) => LineSpanOf[],
  statementOf: (anchor: SpecAnchor) => string | null,
): (anchor: SpecAnchor) => StatementPlace | null {
  return (anchor) => {
    const name = statementOf(anchor);
    const markdown = input.specs?.get(anchor.specPath);

    if (name === null || markdown === undefined) {
      return null;
    }
    const { specPath: path, ordinal } = anchor;
    const lines = linesOf(spansOf(path, markdown).at(ordinal));

    return { repo: input.repo, path, kindWord: kindWordOf(path), name, lines };
  };
}

function kindWordOf(path: string): string {
  return path.startsWith("adrs/") ? "Adr" : "Spec";
}

function linesOf(span: LineSpanOf | undefined): readonly [number, number] {
  return span ? [span.line, span.endLine] : [1, 1];
}

/** A function of a spec's path and markdown, computed once per path. */
function onceEach<T>(
  compute: (path: string, markdown: string) => T,
): (path: string, markdown: string) => T {
  const known = new Map<string, T>();

  return (path, markdown) => {
    const value = known.get(path) ?? compute(path, markdown);

    known.set(path, value);

    return value;
  };
}
