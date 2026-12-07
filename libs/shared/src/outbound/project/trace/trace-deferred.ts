// A trace port chosen at its first read rather than when the Project is built: a Project is composed on many requests that never read the trace, and choosing the port reads the repository's knowledge layer from the database (#4100).

import type { TraceDocumentReads, TracePort } from "./trace-port.js";

type ChosenPort = () => Promise<TracePort>;

/** Every read waits for the port `choose` answers, asked once, at the first read. */
export function deferredTrace(choose: ChosenPort): TracePort {
  let chosen: Promise<TracePort> | undefined;
  const port = () => (chosen ??= choose());

  return {
    ...deferredDocumentReads(port),
    statementsAt: async (repo, span) => (await port()).statementsAt(repo, span),
    testsCovering: async (repo, target) =>
      (await port()).testsCovering(repo, target),
    callers: async (repo, symbol, direction) =>
      (await port()).callers(repo, symbol, direction),
    graphContext: async (repo, opts) => (await port()).graphContext(repo, opts),
    coverageBaseline: async (repo) => (await port()).coverageBaseline(repo),
  };
}

function deferredDocumentReads(port: ChosenPort): TraceDocumentReads {
  return {
    listSpecs: async (repo) => (await port()).listSpecs(repo),
    specSummaries: async (repo) => (await port()).specSummaries(repo),
    listAdrs: async (repo) => (await port()).listAdrs(repo),
    adrSummaries: async (repo) => (await port()).adrSummaries(repo),
    document: async (repo, filePath) => (await port()).document(repo, filePath),
    source: async (repo, filePath) => (await port()).source(repo, filePath),
    graph: async (repo, filePath) => (await port()).graph(repo, filePath),
    ring: async (repo, filePath) => (await port()).ring(repo, filePath),
    allSpecs: async () => (await port()).allSpecs(),
    allAdrs: async () => (await port()).allAdrs(),
  };
}
