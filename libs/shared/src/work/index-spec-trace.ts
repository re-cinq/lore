// Barrel for the spec-traceability graph (./spec-trace/*): re-exported from index.ts to keep the top-level barrel under the file-size limit.
export { projectSpecFile } from "./spec-trace/project-spec-file.js";
export { projectAdrFile } from "./spec-trace/project-adr-file.js";
export {
  descriptorsFromVitestList,
  groupRunsByFile,
  type VitestListEntry,
} from "../domain/spec-trace/trace-descriptors.js";
export {
  bindDescriptorsToSpecLinks,
  type SpecSource,
} from "./spec-trace/bind-descriptors-to-spec-links.js";
export { resolveTestLines } from "./spec-trace/resolve-test-lines.js";
export {
  parseSpecAnchor,
  parseSpecAnchors,
  type SpecAnchor,
} from "../domain/spec-trace/spec-anchor.js";
export {
  ingestSpecTrace,
  type SpecTraceOutcome,
} from "./spec-trace/ingest-spec-trace.js";
export {
  upsertOverlay,
  readOverlay,
  dropOverlay,
  type OverlayRecord,
} from "./spec-trace/overlay.js";
export {
  testsCovering,
  testsCoveringInScope,
  preferOverlay,
  type CoveringTest,
  type CoverageTarget,
} from "../outbound/spec-trace/tests-covering.js";
export {
  callersOf,
  type CodeCaller,
  type CallDirection,
} from "../outbound/spec-trace/code-callers.js";
export {
  projectCodeFile,
  deleteCodeFile,
  listCodeFilePaths,
} from "./spec-trace/project-code-file.js";
export { codeDefinitionsOf } from "./spec-trace/code-definitions.js";
export {
  failuresTouching,
  type FailureHit,
} from "../outbound/spec-trace/failure-reads.js";
export {
  mainScope,
  overlayScope,
  overlayBranchOf,
  isOverlay,
  scopedXid,
  rootEdge,
  type TraceScope,
} from "../domain/spec-trace/trace-scope.js";
export {
  deleteSpecSubtree,
  deleteAdrSubtree,
  listGraphDocPaths,
  selectPruneCandidates,
} from "./spec-trace/prune-removed-docs.js";
export {
  listTestFilePaths,
  pruneTestFiles,
} from "./spec-trace/prune-test-files.js";
export {
  assembleTraceDocument,
  type TraceDocument,
  type TraceStatement,
  type TraceSection,
  type TraceLinkRef,
  type TraceCoverage,
  type StatementState as TraceStatementState,
} from "../domain/spec-trace/assemble-trace-document.js";
export {
  fetchTraceDocument,
  listSpecDocuments,
  listAdrDocuments,
  listAllSpecDocuments,
  listAllAdrDocuments,
  listSpecSummaries,
  listAdrSummaries,
  type SpecSummary,
  type AdrSummary,
} from "../outbound/spec-trace/trace-document-listing.js";
export {
  fetchSpecGraph,
  fetchSpecRing,
  flattenSpecGraph,
  flattenSpecRing,
  specLabel,
  adrLabel,
  UNGROUPED_SECTION,
  type SpecGraph,
  type SpecGraphNode,
  type SpecGraphLink,
  type SpecRing,
  type RingSection,
  type RingStatement,
} from "../outbound/spec-trace/spec-graph.js";
export {
  computeImpact,
  buildImpactAnnotations,
  buildImpactComment,
  IMPACT_COMMENT_MARKER,
  parseRanges,
  type ChangedRange,
  type ChangedDoc,
  type ImpactOptions,
  type ImpactReport,
  type ImpactStatement,
  type OrphanStatement,
  type ImpactAnnotation,
} from "./spec-trace/trace-impact.js";
export {
  readGraphBaseline,
  stampGraphBaseline,
  type GraphBaseline,
} from "./spec-trace/graph-baseline.js";
export {
  assembleGraphContext,
  fetchGraphContext,
  DEFAULT_LIMIT as GRAPH_CONTEXT_DEFAULT_LIMIT,
  type GraphContextBlock,
  type GraphContextStatement,
  type GraphContextResult,
  type GraphSignal,
} from "../outbound/spec-trace/graph-context.js";
export {
  matchesAnyGlob,
  parseIngestPatterns,
} from "./spec-trace/ingest-patterns.js";
