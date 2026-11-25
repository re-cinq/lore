import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  createDgraphClient,
  ingestSpecTrace,
  projectAdrFile,
  projectSpecFile,
  projectCodeFile,
  listCodeFilePaths,
  deleteCodeFile,
  listGraphDocPaths,
  deleteSpecSubtree,
  deleteAdrSubtree,
  listTestFilePaths,
  pruneTestFiles,
  getQueryEmbeddings,
  type SpecTraceOutcome,
  type DgraphClientPort,
} from "@re-cinq/lore-shared";
import { projectFor } from "../../../outbound/project-boot.js";
import { projectSpecMetered } from "./spec-projection-meter.js";
import {
  mirrorDocFor,
  unmirrorDocFor,
  type MirroredDoc,
} from "../../../work/utopia/docs/mirror-doc.js";
import {
  mirrorCodeFor,
  mirrorReportFor,
  unmirrorCodeFor,
  unmirrorTestFilesFor,
  type MirroredCode,
  type MirroredReport,
} from "../../../work/utopia/test-coverage/mirror-coverage.js";

export type { MirroredDoc };
export type { MirroredCode, MirroredReport };

/** How one doc file is projected: `force` re-projects a file whose content hash has not changed; `commit` is where the files its links cite are read. */
export interface DocProjection {
  force: boolean;
  commit: string;
}

type ProjectDoc = (
  repo: string,
  path: string,
  content: string,
  projection: DocProjection,
) => Promise<{ projected: boolean }>;

/** The graph writes one incremental delta needs, as a seam the route's tests can replace. */
export interface IngestDeltaDeps {
  /** Availability gate + the client the default projectors close over. */
  dgraph(): DgraphClientPort | null;
  projectSpec: ProjectDoc;
  projectAdr: ProjectDoc;
  projectCode: ProjectDoc;
  /** Every spec path the graph holds for the repo, which a full ingest prunes against. */
  listSpecs(repo: string): Promise<string[]>;
  listAdrs(repo: string): Promise<string[]>;
  listCode(repo: string): Promise<string[]>;
  deleteSpec(repo: string, path: string): Promise<void>;
  deleteAdr(repo: string, path: string): Promise<void>;
  deleteCode(repo: string, path: string): Promise<void>;
  ingestReport(repo: string, payload: unknown): Promise<SpecTraceOutcome>;
  pruneTests(repo: string, files: string[]): Promise<{ prunedChunks: number }>;
  /** Every test file the graph holds rows for in the repo, which a full ingest prunes against. */
  listTests(repo: string): Promise<string[]>;
  /** The repo's default branch: a test report for any other branch is work in flight, kept as evidence and projected nowhere. */
  defaultBranch(repo: string): Promise<string>;
  /** Stamps `lore.repos.last_ingested_at`, which the repo list and `/api/repo-status` report as the context's age. */
  markIngested(repo: string): Promise<void>;
  /** The Utopia mirror of one projected spec or ADR (specs/utopia-graph-mirror); a no-op on a repo not set up there. */
  mirrorDoc(repo: string, doc: MirroredDoc): Promise<void>;
  unmirrorDoc(repo: string, path: string): Promise<void>;
  /** The Utopia mirror of one default-branch test report: one item per test file. */
  mirrorReport(repo: string, mirrored: MirroredReport): Promise<void>;
  unmirrorTests(repo: string, paths: string[]): Promise<void>;
  /** The Utopia mirror of one code delta: one item per source file, its definitions and the links between them. */
  mirrorCode(repo: string, mirrored: MirroredCode): Promise<void>;
  unmirrorCode(repo: string, paths: string[]): Promise<void>;
}

/** The client every projector needs; a delta that reached here without one is a wiring bug, not a request error. */
function requireClient(
  dgraph: () => DgraphClientPort | null,
): DgraphClientPort {
  const client = dgraph();

  enforceTrue(client, Error, "ingest-delta: no dgraph client");

  return client!;
}

type DocDeps = Pick<
  IngestDeltaDeps,
  | "projectSpec"
  | "projectAdr"
  | "projectCode"
  | "listSpecs"
  | "listAdrs"
  | "listCode"
  | "deleteSpec"
  | "deleteAdr"
  | "deleteCode"
>;

/** The doc-kind writes: project one file, list what the graph holds, delete one subtree. */
function docDeps(must: () => DgraphClientPort): DocDeps {
  return {
    projectSpec: (repo, path, content, projection) =>
      projectSpecReadingLinks(
        must(),
        { repo, filePath: path, content },
        projection,
      ),
    projectAdr: (repo, path, content, projection) =>
      projectAdrFile({ repo, filePath: path, content }, must(), projection),
    projectCode: (repo, path, content, projection) =>
      projectCodeFile({ repo, filePath: path, content }, must(), projection),
    listSpecs: (repo) => listGraphDocPaths(must(), "Spec", repo),
    listAdrs: (repo) => listGraphDocPaths(must(), "ADR", repo),
    deleteSpec: (repo, path) => deleteSpecSubtree(must(), repo, path),
    deleteAdr: (repo, path) => deleteAdrSubtree(must(), repo, path),
    listCode: (repo) => listCodeFilePaths(must(), repo),
    deleteCode: (repo, path) => deleteCodeFile(must(), repo, path),
  };
}

/** One spec projected with the files its links cite read from GitHub at the delta's commit, logging where its time went. */
async function projectSpecReadingLinks(
  dgraph: DgraphClientPort,
  document: { repo: string; filePath: string; content: string },
  { force, commit }: DocProjection,
): Promise<{ projected: boolean }> {
  const { repo: files } = await projectFor(document.repo);

  return projectSpecMetered(projectSpecFile, document, {
    dgraph,
    embed: getQueryEmbeddings,
    readLinked: (linked) => files.read(linked, commit),
    commit,
    force,
  });
}

/** The Utopia writes that follow each graph write. */
const UTOPIA_MIRROR: Pick<
  IngestDeltaDeps,
  | "mirrorDoc"
  | "unmirrorDoc"
  | "mirrorReport"
  | "unmirrorTests"
  | "mirrorCode"
  | "unmirrorCode"
> = {
  mirrorDoc: mirrorDocFor,
  unmirrorDoc: unmirrorDocFor,
  mirrorReport: mirrorReportFor,
  unmirrorTests: unmirrorTestFilesFor,
  mirrorCode: mirrorCodeFor,
  unmirrorCode: unmirrorCodeFor,
};

type GraphWrites = Pick<
  IngestDeltaDeps,
  keyof DocDeps | "ingestReport" | "pruneTests" | "listTests"
>;

/** What a deployment with no graph store writes to it: nothing, and it holds nothing to prune against. */
const NO_GRAPH: GraphWrites = {
  projectSpec: async () => ({ projected: false }),
  projectAdr: async () => ({ projected: false }),
  projectCode: async () => ({ projected: false }),
  listSpecs: async () => [],
  listAdrs: async () => [],
  listCode: async () => [],
  deleteSpec: async () => undefined,
  deleteAdr: async () => undefined,
  deleteCode: async () => undefined,
  ingestReport: async () => ({
    kind: "test-report",
    testChunks: 0,
    validatedBy: 0,
    violated: 0,
    coverageNodes: 0,
    coversEdges: 0,
  }),
  pruneTests: async () => ({ prunedChunks: 0 }),
  listTests: async () => [],
};

/** The deps one delta runs with: as given when a graph store is configured, else with every graph write skipped, so the pointer, the report evidence and the Utopia mirror go on without it. */
export function graphOrSkipped(deps: IngestDeltaDeps): IngestDeltaDeps {
  return deps.dgraph() ? deps : { ...deps, ...NO_GRAPH };
}

/** The production deps, with the dgraph client created once and shared by every projector. */
export const defaultDeps = (): IngestDeltaDeps => {
  let client: DgraphClientPort | null | undefined;
  const dgraph = () =>
    client === undefined ? (client = createDgraphClient()) : client;
  const must = () => requireClient(dgraph);

  return {
    dgraph,
    ...docDeps(must),
    ingestReport: (repo, payload) =>
      ingestSpecTrace(must(), repo, "test-report", payload),
    pruneTests: (repo, files) => pruneTestFiles(must(), repo, files),
    listTests: (repo) => listTestFilePaths(must(), repo),
    defaultBranch: async (repo) =>
      (await projectFor(repo)).repo.defaultBranch(),
    markIngested: async (repo) =>
      (await projectFor(repo)).settings.markIngested(),
    ...UTOPIA_MIRROR,
  };
};
