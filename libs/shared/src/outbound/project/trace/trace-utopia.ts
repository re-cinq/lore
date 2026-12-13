// The trace port answered from Utopia: a document's `doc:<path>` item from the repo's docs source, derived into the spec page's shapes; the lists of mirrored documents from Lore's own record of what it pushed; and the reads that start from code from the mirror's graph and the `code:` and `test:` items (trace-utopia-code.ts, trace-utopia-callers.ts), or, for each relation the repo reads as edges, from the source's edges (trace-utopia-composed.ts).

import type { TraceDocument } from "../../../domain/spec-trace/assemble-trace-document.js";
import { gatedSpecReads, type SpecAtCommit } from "./trace-utopia-placing.js";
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
import type { CodeReads } from "./trace-utopia-code.js";
import { utopiaCallers } from "./trace-utopia-callers.js";
import {
  edgeTraceReads,
  type EdgeTraceReads,
} from "./trace-utopia-edge-reads.js";
import {
  composedStatementsAt,
  composedTestsCovering,
  edgeReadPlanOf,
  type ComposedReads,
} from "./trace-utopia-composed.js";
import { enforceTrue } from "../../../lib/enforce.js";
import {
  mirroredFile,
  sourceOf,
  statementLookup,
  type RepoContext,
} from "./trace-utopia-files.js";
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

export type { SpecAtCommit };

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
    const reads = await this.composedReadsOf(repo, this.scope());

    return reads ? composedStatementsAt(reads, span) : [];
  }

  async testsCovering(
    repo: string,
    target: CoverageTarget,
  ): Promise<CoveringTest[]> {
    const reads = await this.composedReadsOf(repo, this.scope());

    return reads ? composedTestsCovering(reads, target) : [];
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

  /** The repo's code reads, each relation from where the repo's state for it says, or null before its test-coverage source exists; its settings are read only once that source is there. */
  private async composedReadsOf(
    repo: string,
    scope: Scope,
  ): Promise<ComposedReads | null> {
    const source = await this.records.coverageSource(repo);

    if (!source) {
      return null;
    }
    const plan = edgeReadPlanOf(await this.records.edgeStates(repo));
    const graph = new UtopiaCodeGraph(repo, source, {
      records: this.records,
      ...scope,
    });
    let edges: EdgeTraceReads | undefined;

    return {
      plan,
      itemReads: this.codeReadsOver(repo, scope, graph),
      edgeReads: () => (edges ??= this.edgeReadsOver(repo, scope, graph)),
    };
  }

  /** The code reads over the repo's statement items; a statement's document is read on the first statement asked for. */
  private codeReadsOver(
    repo: string,
    scope: Scope,
    graph: UtopiaCodeGraph,
  ): CodeReads {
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

  /** The repo's edges by name from its `test-coverage` source, its documents' statements by name and by lines, and a source file's definitions, read only for an edge that cites a line by hash; built only for a read that follows a relation as edges. */
  private edgeReadsOver(
    repo: string,
    scope: Scope,
    graph: UtopiaCodeGraph,
  ): EdgeTraceReads {
    const { source } = graph;
    const read = scope.graph.edgesOf;

    enforceTrue(read, Error, "these Utopia reads offer no edge read");
    // Read on the first document asked for, and once: a caller that asks for none starts no read, and a read that fails is the asker's to handle.
    let context: ReturnType<typeof this.contextOf> | undefined;

    return edgeTraceReads(
      repo,
      (name) => read!(source.kbId, source.sourceId, name),
      async (path) => {
        context ??= this.contextOf(repo, scope);

        return mirroredFile(await context, path);
      },
      (path) => graph.definitions(path),
    );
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
