// The trace port answered from Utopia: a document's `doc:<path>` item from the repo's docs source, derived into the spec page's shapes; the lists of mirrored documents from Lore's own record of what it pushed; and the reads that start from code from the mirror's graph and the `code:` and `test:` items (trace-utopia-code.ts, trace-utopia-callers.ts).

import {
  assembleTraceDocument,
  type TraceDocument,
} from "../../../domain/spec-trace/assemble-trace-document.js";
import type { ReportedRun } from "../../../domain/utopia/docs/mirrored-links.js";
import {
  gatedSpecReads,
  placingOf,
  type SpecAtCommit,
} from "./trace-utopia-placing.js";
import {
  fileOfDocText,
  mirroredTraceDocument,
} from "../../../domain/utopia/docs/mirrored-trace-document.js";
import { statementPathOf } from "../../../domain/utopia/names.js";
import type {
  LinkedStatement,
  LineSpan,
} from "../../spec-trace/statements-at.js";
import type { MirroredDocRecords } from "./mirrored-docs-pg.js";
import {
  adrSummaryOf,
  entriesOf,
  pathsOf,
  specSummaryOf,
} from "./trace-utopia-listing.js";
import {
  mirroredGraphContext,
  mirroredSpecGraph,
  mirroredSpecRing,
} from "./trace-utopia-shapes.js";
import {
  utopiaStatementsAt,
  utopiaTestsCovering,
  type CodeReads,
} from "./trace-utopia-code.js";
import { utopiaCallers } from "./trace-utopia-callers.js";
import { UtopiaCodeGraph } from "./utopia-code-graph.js";
import {
  scopeOf,
  type DocumentReads,
  type GraphReads,
  type Scope,
} from "./utopia-scope.js";
import type {
  AdrSummary,
  CallDirection,
  CodeCaller,
  CoverageBaseline,
  CoverageTarget,
  CoveringTest,
  GlobalDocEntry,
  GraphContextBlock,
  SpecGraph,
  SpecRing,
  SpecSummary,
  TracePort,
} from "./trace-port.js";

/** What one repo's document reads share: where its docs live, the ADRs it holds, its newest test report, and, for a read that shows a code link's line, the mirror's code. */
interface RepoContext {
  repo: string;
  adrPaths: string[];
  run: ReportedRun | undefined;
  fetchText(path: string): Promise<string | null>;
  /** A spec as it stood at a commit; each document asks once per commit its report's anchors name, and a call of the port derives each document once. */
  specAt(path: string, commit: string): Promise<string | null>;
  code: UtopiaCodeGraph | null;
}

export type { SpecAtCommit };

/** The document a path names, with its file when Utopia holds it. */
interface MirroredFile {
  file: string | null;
  document: TraceDocument;
}

const DOC_KIND = /^File: [^\n]*\nRepository: [^\n]*\nKind: ([a-z]+)\n/;

export class UtopiaTrace implements TracePort {
  constructor(
    private readonly records: MirroredDocRecords,
    private readonly reads: DocumentReads,
    private readonly graphReads: GraphReads,
    private readonly specsAtCommit: SpecAtCommit,
  ) {}

  async listSpecs(repo: string): Promise<string[]> {
    return pathsOf(await this.records.listed("spec", repo));
  }

  async listAdrs(repo: string): Promise<string[]> {
    return pathsOf(await this.records.listed("adr", repo));
  }

  async specSummaries(repo: string): Promise<SpecSummary[]> {
    const context = await this.contextOf(repo, this.scope());
    const paths = await this.listSpecs(repo);

    return Promise.all(
      paths.map(async (filePath) =>
        specSummaryOf(filePath, await mirroredFile(context, filePath)),
      ),
    );
  }

  async adrSummaries(repo: string): Promise<AdrSummary[]> {
    const [reader, paths] = await Promise.all([
      this.textReader(repo, this.scope()),
      this.listAdrs(repo),
    ]);

    return Promise.all(
      paths.map(async (filePath) =>
        adrSummaryOf(filePath, await sourceOf(reader, filePath)),
      ),
    );
  }

  async document(repo: string, filePath: string): Promise<TraceDocument> {
    const scope = this.scope();
    const code = await this.codeGraphOf(repo, scope);

    return (
      await mirroredFile(await this.contextOf(repo, scope, code), filePath)
    ).document;
  }

  async source(repo: string, filePath: string): Promise<string | null> {
    return sourceOf(await this.textReader(repo, this.scope()), filePath);
  }

  async graph(repo: string, filePath?: string): Promise<SpecGraph> {
    const scope = this.scope();
    const context = await this.contextOf(
      repo,
      scope,
      await this.codeGraphOf(repo, scope),
    );
    const paths = filePath ? [filePath] : await this.listSpecs(repo);
    const files = await Promise.all(
      paths.map((path) => mirroredFile(context, path)),
    );

    return mirroredSpecGraph(
      repo,
      files.map((file) => file.document),
    );
  }

  /** A ring shows no line, so it reads no `code:` item: derived as the spec summaries are. */
  async ring(repo: string, filePath: string): Promise<SpecRing> {
    const context = await this.contextOf(repo, this.scope());

    return mirroredSpecRing((await mirroredFile(context, filePath)).document);
  }

  async allSpecs(): Promise<GlobalDocEntry[]> {
    return entriesOf(await this.records.listed("spec"), "spec");
  }

  async allAdrs(): Promise<GlobalDocEntry[]> {
    return entriesOf(await this.records.listed("adr"), "adr");
  }

  async statementsAt(repo: string, span: LineSpan): Promise<LinkedStatement[]> {
    const reads = await this.codeReadsOf(repo, this.scope());

    return reads ? utopiaStatementsAt(reads, span) : [];
  }

  async testsCovering(
    repo: string,
    target: CoverageTarget,
  ): Promise<CoveringTest[]> {
    const reads = await this.codeReadsOf(repo, this.scope());

    return reads ? utopiaTestsCovering(reads, target) : [];
  }

  async callers(
    repo: string,
    symbol: string,
    direction: CallDirection,
  ): Promise<CodeCaller[]> {
    const code = await this.codeGraphOf(repo, this.scope());

    return code ? utopiaCallers(code, symbol, direction) : [];
  }

  /** The repo's statements linked to a test, code or an ADR, read from its derived spec documents and ranked as the graph's coupling block ranks them. */
  async graphContext(
    repo: string,
    opts?: { limit?: number },
  ): Promise<GraphContextBlock> {
    const context = await this.contextOf(repo, this.scope());
    const paths = await this.listSpecs(repo);
    const files = await Promise.all(
      paths.map((path) => mirroredFile(context, path)),
    );

    return mirroredGraphContext(
      files.map((file) => file.document),
      opts,
    );
  }

  coverageBaseline(repo: string): Promise<CoverageBaseline> {
    return this.records.coverageBaseline(repo);
  }

  /** A fresh gate for one call of the port. */
  private scope(): Scope {
    return scopeOf({ reads: this.reads, graph: this.graphReads });
  }

  private async contextOf(
    repo: string,
    scope: Scope,
    code: UtopiaCodeGraph | null = null,
  ): Promise<RepoContext> {
    const [reader, adrs, run] = await Promise.all([
      this.textReader(repo, scope),
      this.records.listed("adr", repo),
      this.records.latestRun(repo),
    ]);

    return {
      ...reader,
      repo,
      adrPaths: pathsOf(adrs),
      run,
      code,
      specAt: gatedSpecReads(repo, this.specsAtCommit),
    };
  }

  /** The repo's code as the mirror holds it, or null before its test-coverage source exists. */
  private async codeGraphOf(
    repo: string,
    scope: Scope,
  ): Promise<UtopiaCodeGraph | null> {
    const source = await this.records.coverageSource(repo);
    const using = { records: this.records, ...scope };

    return source ? new UtopiaCodeGraph(repo, source, using) : null;
  }

  private async codeReadsOf(
    repo: string,
    scope: Scope,
  ): Promise<CodeReads | null> {
    const graph = await this.codeGraphOf(repo, scope);

    if (!graph) {
      return null;
    }
    let lookup: Promise<ReturnType<typeof statementLookup>> | undefined;

    return {
      graph,
      statement: async (name) => {
        lookup ??= this.contextOf(repo, scope, graph).then((context) =>
          statementLookup(context, graph),
        );

        return (await lookup)(name);
      },
    };
  }

  /** Reads a `doc:<path>` item's text from the repo's docs source; every read is null when the repo has none. */
  private async textReader(
    repo: string,
    scope: Scope,
  ): Promise<Pick<RepoContext, "fetchText">> {
    const source = await this.records.docsSource(repo);

    return {
      fetchText: async (path) => {
        const stored =
          source &&
          (await scope.reads.documentByExternalId(
            source.kbId,
            source.sourceId,
            `doc:${path}`,
          ));

        return stored ? stored.content : null;
      },
    };
  }
}

/** The file without the lines that say where it lives, or null when Utopia holds no such document. */
async function sourceOf(
  reader: Pick<RepoContext, "fetchText">,
  path: string,
): Promise<string | null> {
  const text = await reader.fetchText(path);

  return text === null ? null : fileOfDocText(text);
}

/** A spec's document derived from its text; any other path reads as the empty document Dgraph answers for a spec it does not hold. */
async function mirroredFile(
  context: RepoContext,
  path: string,
): Promise<MirroredFile> {
  const text = await context.fetchText(path);

  if (text === null || DOC_KIND.exec(text)?.[1] !== "spec") {
    return { file: null, document: assembleTraceDocument({}) };
  }
  const file = fileOfDocText(text);
  const read = {
    ...context,
    path,
    text,
    ...(await placingOf(context, path, file)),
  };

  return { file, document: mirroredTraceDocument(read) };
}

/** A statement by the name its `stmt:` item gives it, from its spec's derived document, each spec derived once. */
function statementLookup(context: RepoContext, code: UtopiaCodeGraph) {
  const documents = new Map<string, Promise<MirroredFile>>();

  return async (name: string) => {
    const specPath = statementPathOf(code.pathOf(name) ?? "");

    if (specPath === null) {
      return null;
    }
    const started = documents.get(specPath) ?? mirroredFile(context, specPath);

    documents.set(specPath, started);
    const { document } = await started;
    const wanted = name.toLowerCase();

    return (
      document.statements.find((s) => s.uid.toLowerCase() === wanted) ?? null
    );
  };
}
