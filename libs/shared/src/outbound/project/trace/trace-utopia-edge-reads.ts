// The reads `trace-utopia-edges.ts` answers from: a source's edges by name, each name read once, and a document's statements by the lines they span.

import type { TraceDocument } from "../../../domain/spec-trace/assemble-trace-document.js";
import { statementLineSpans } from "../../../domain/spec-segment.js";
import type { EdgeLines } from "../../../domain/utopia/edges/edge-sets.js";
import type { ReadEdge } from "../../utopia/utopia-edge-reads.js";
import type { EdgeTraceReads } from "./trace-utopia-edges.js";

/** A mirrored document's text and the document derived from it. */
export interface DerivedFile {
  file: string | null;
  document: TraceDocument;
}

export function edgeTraceReads(
  repo: string,
  read: (name: string) => Promise<ReadEdge[]>,
  fileOf: (path: string) => Promise<DerivedFile>,
): EdgeTraceReads {
  return {
    repo,
    edgesOf: onceByKey((name) => name.toLowerCase(), read),
    statementsAt: statementsByLines(onceByKey((path) => path, fileOf)),
  };
}

/** The statements of a document whose own lines meet the lines asked: its statements' lines are `statementLineSpans` over its text, the same ordinals its derived document gives them. */
function statementsByLines(fileOf: (path: string) => Promise<DerivedFile>) {
  return async (path: string, [start, end]: EdgeLines) => {
    const { file, document } = await fileOf(path);
    const ordinals = new Set(
      statementLineSpans(file ?? "").flatMap(({ line, endLine }, ordinal) =>
        line <= end && start <= endLine ? [ordinal] : [],
      ),
    );

    return document.statements.filter(({ ordinal }) => ordinals.has(ordinal));
  };
}

function onceByKey<T>(
  keyOf: (asked: string) => string,
  load: (asked: string) => Promise<T>,
): (asked: string) => Promise<T> {
  const known = new Map<string, Promise<T>>();

  return (asked) => {
    const key = keyOf(asked);
    const started = known.get(key) ?? load(asked);

    known.set(key, started);

    return started;
  };
}
