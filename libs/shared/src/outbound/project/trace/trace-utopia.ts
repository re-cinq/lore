// The trace port answered from Utopia: a document's `doc:<path>` item from the repo's docs source, derived into the spec page's shapes; the lists of mirrored documents from Lore's own record of what it pushed; and the reads that start from code from the mirror's graph and the `code:` and `test:` items (trace-utopia-code.ts, trace-utopia-callers.ts).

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
import {
  utopiaStatementsAt,
  utopiaTestsCovering,
  type CodeReads,
} from "./trace-utopia-code.js";
import { utopiaCallers } from "./trace-utopia-callers.js";
import {
  edgeStatementsAt,
  edgeTestsCovering,
  type EdgeTraceReads,
} from "./trace-utopia-edges.js";
import { edgeTraceReads } from "./trace-utopia-edge-reads.js";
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
    const edges = await this.edgeReadsOf(repo, this.scope());

    if (edges) {
      return edgeStatementsAt(edges, span);
    }
    const reads = await this.codeReadsOf(repo, this.scope());

    return reads ? utopiaStatementsAt(reads, span) : [];
  }

  async testsCovering(
    repo: string,
    target: CoverageTarget,
  ): Promise<CoveringTest[]> {
    const edges = await this.edgeReadsOf(repo, this.scope());

    if (edges) {
      return edgeTestsCovering(edges, target);
    }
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

  /** The repo's edges by name from its `test-coverage` source, and its documents' statements by lines, or null before that source exists or from reads without the edge route. */
  private async edgeReadsOf(
    repo: string,
    scope: Scope,
  ): Promise<EdgeTraceReads | null> {
    const read = scope.graph.edgesOf;
    // Asked only where the reads come from edges: without them a call costs no query more than before.
    const source = read && (await this.records.coverageSource(repo));

    if (!source) {
      return null;
    }
    // Read on the first document asked for, and once: a caller that asks for none starts no read, and a read that fails is the asker's to handle.
    let context: ReturnType<typeof this.contextOf> | undefined;

    return edgeTraceReads(
      repo,
      (name) => read(source.kbId, source.sourceId, name),
      async (path) => {
        context ??= this.contextOf(repo, scope);

        return mirroredFile(await context, path);
      },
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
