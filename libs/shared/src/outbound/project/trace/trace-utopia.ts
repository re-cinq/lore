// The document and listing reads of the trace port answered from Utopia: a document's `doc:<path>` item from the repo's docs source, derived into the spec page's shapes, and the lists of mirrored documents from Lore's own record of what it pushed.

import {
  assembleTraceDocument,
  basename,
  type TraceDocument,
} from "../../../domain/spec-trace/assemble-trace-document.js";
import { summarizeMarkdown } from "../../../domain/spec-trace/summarize-markdown.js";
import { docStatusPill, type DocKind } from "../../../domain/spec-status.js";
import type { ReportedRun } from "../../../domain/utopia/docs/mirrored-links.js";
import {
  fileOfDocText,
  mirroredTraceDocument,
} from "../../../domain/utopia/docs/mirrored-trace-document.js";
import type { UtopiaReads } from "../../utopia/utopia-reads.js";
import type { ListedDoc, MirroredDocRecords } from "./mirrored-docs-pg.js";
import { mirroredSpecGraph, mirroredSpecRing } from "./trace-utopia-shapes.js";
import type {
  AdrSummary,
  GlobalDocEntry,
  SpecGraph,
  SpecRing,
  SpecSummary,
  TraceDocumentReads,
} from "./trace-port.js";

/** What one repo's document reads share: where its docs live, the ADRs it holds and its newest test report. */
interface RepoContext {
  repo: string;
  adrPaths: string[];
  run: ReportedRun | undefined;
  fetchText(path: string): Promise<string | null>;
}

/** The document a path names, with its file when Utopia holds it. */
interface MirroredFile {
  file: string | null;
  document: TraceDocument;
}

const DOC_KIND = /^File: [^\n]*\nRepository: [^\n]*\nKind: ([a-z]+)\n/;

export class UtopiaTrace implements TraceDocumentReads {
  constructor(
    private readonly records: MirroredDocRecords,
    private readonly reads: Pick<UtopiaReads, "documentByExternalId">,
  ) {}

  async listSpecs(repo: string): Promise<string[]> {
    return pathsOf(await this.records.listed("spec", repo));
  }

  async listAdrs(repo: string): Promise<string[]> {
    return pathsOf(await this.records.listed("adr", repo));
  }

  async specSummaries(repo: string): Promise<SpecSummary[]> {
    const context = await this.contextOf(repo);
    const paths = await this.listSpecs(repo);

    return Promise.all(
      paths.map(async (filePath) =>
        specSummaryOf(filePath, await mirroredFile(context, filePath)),
      ),
    );
  }

  async adrSummaries(repo: string): Promise<AdrSummary[]> {
    const [reader, paths] = await Promise.all([
      this.textReader(repo),
      this.listAdrs(repo),
    ]);

    return Promise.all(
      paths.map(async (filePath) =>
        adrSummaryOf(filePath, await sourceOf(reader, filePath)),
      ),
    );
  }

  async document(repo: string, filePath: string): Promise<TraceDocument> {
    return (await mirroredFile(await this.contextOf(repo), filePath)).document;
  }

  async source(repo: string, filePath: string): Promise<string | null> {
    return sourceOf(await this.textReader(repo), filePath);
  }

  async graph(repo: string, filePath?: string): Promise<SpecGraph> {
    const context = await this.contextOf(repo);
    const paths = filePath ? [filePath] : await this.listSpecs(repo);
    const files = await Promise.all(
      paths.map((path) => mirroredFile(context, path)),
    );

    return mirroredSpecGraph(
      repo,
      files.map((file) => file.document),
    );
  }

  async ring(repo: string, filePath: string): Promise<SpecRing> {
    return mirroredSpecRing(await this.document(repo, filePath));
  }

  async allSpecs(): Promise<GlobalDocEntry[]> {
    return entriesOf(await this.records.listed("spec"), "spec");
  }

  async allAdrs(): Promise<GlobalDocEntry[]> {
    return entriesOf(await this.records.listed("adr"), "adr");
  }

  private async contextOf(repo: string): Promise<RepoContext> {
    const [reader, adrs, run] = await Promise.all([
      this.textReader(repo),
      this.records.listed("adr", repo),
      this.records.latestRun(repo),
    ]);

    return { ...reader, repo, adrPaths: pathsOf(adrs), run };
  }

  /** Reads a `doc:<path>` item's text from the repo's docs source; every read is null when the repo has none. */
  private async textReader(
    repo: string,
  ): Promise<Pick<RepoContext, "fetchText">> {
    const source = await this.records.docsSource(repo);

    return {
      fetchText: async (path) => {
        const stored =
          source &&
          (await this.reads.documentByExternalId(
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

  return {
    file: fileOfDocText(text),
    document: mirroredTraceDocument({ ...context, path, text }),
  };
}

function specSummaryOf(filePath: string, mirrored: MirroredFile): SpecSummary {
  const { title, description, coverage } = mirrored.document;

  return {
    filePath,
    title,
    description,
    coverage,
    status: statusOf(filePath, mirrored.file, "spec"),
  };
}

function adrSummaryOf(filePath: string, source: string | null): AdrSummary {
  const { title, description } = summarizeMarkdown(source ?? "");

  return {
    filePath,
    title: title || basename(filePath),
    description,
    status: statusOf(filePath, source, "adr"),
  };
}

/** Only a spec's `spec.md` carries a status row; an ADR's status is in its frontmatter. */
function statusOf(path: string, source: string | null, kind: DocKind) {
  const carries = kind === "adr" || basename(path) === "spec.md";

  return carries && source ? docStatusPill(source, kind) : null;
}

function entriesOf(listed: ListedDoc[], kind: DocKind): GlobalDocEntry[] {
  return listed.map(({ repo, path, status }) => ({
    repo,
    filePath: path,
    status: kind === "adr" || basename(path) === "spec.md" ? status : null,
  }));
}

function pathsOf(listed: ListedDoc[]): string[] {
  return listed.map((doc) => doc.path);
}
