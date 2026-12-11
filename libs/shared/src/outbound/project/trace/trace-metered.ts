// A trace port whose every read is counted as answered or failed, so a store that fails its reads shows in the metrics whether it answers the caller (`utopia`) or is only compared (`both`).

import {
  recordTraceRead,
  type TraceReadOutcome,
} from "../../otel/trace-metrics.js";
import type { TraceDocumentReads, TracePort } from "./trace-port.js";

export type CountRead = (
  read: keyof TracePort,
  outcome: TraceReadOutcome,
) => void;

/** The same answers and the same failures as `port`, each counted once it settled. */
export function meteredTrace(
  port: TracePort,
  count: CountRead = recordTraceRead,
): TracePort {
  const counted = countedBy(count);

  return {
    ...meteredDocumentReads(port, counted),
    statementsAt: (repo, span) =>
      counted("statementsAt", port.statementsAt(repo, span)),
    testsCovering: (repo, target) =>
      counted("testsCovering", port.testsCovering(repo, target)),
    callers: (repo, symbol, direction) =>
      counted("callers", port.callers(repo, symbol, direction)),
    graphContext: (repo, opts) =>
      counted("graphContext", port.graphContext(repo, opts)),
    coverageBaseline: (repo) =>
      counted("coverageBaseline", port.coverageBaseline(repo)),
  };
}

function countedBy(count: CountRead): Counted {
  return (read, answer) =>
    answer.then(
      (value) => {
        count(read, "ok");

        return value;
      },
      (failure: unknown) => {
        count(read, "error");
        throw failure;
      },
    );
}

type Counted = <T>(read: keyof TracePort, answer: Promise<T>) => Promise<T>;

function meteredDocumentReads(
  port: TracePort,
  counted: Counted,
): TraceDocumentReads {
  return {
    listSpecs: (repo) => counted("listSpecs", port.listSpecs(repo)),
    specSummaries: (repo) => counted("specSummaries", port.specSummaries(repo)),
    listAdrs: (repo) => counted("listAdrs", port.listAdrs(repo)),
    adrSummaries: (repo) => counted("adrSummaries", port.adrSummaries(repo)),
    document: (repo, filePath) =>
      counted("document", port.document(repo, filePath)),
    source: (repo, filePath) => counted("source", port.source(repo, filePath)),
    graph: (repo, filePath) => counted("graph", port.graph(repo, filePath)),
    ring: (repo, filePath) => counted("ring", port.ring(repo, filePath)),
    allSpecs: () => counted("allSpecs", port.allSpecs()),
    allAdrs: () => counted("allAdrs", port.allAdrs()),
  };
}
