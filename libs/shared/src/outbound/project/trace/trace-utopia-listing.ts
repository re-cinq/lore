// The list and card shapes of the mirrored documents: a spec's or an ADR's summary and status pill, and every repo's documents of a kind, as Dgraph's listing reads answer them.

import {
  basename,
  type TraceDocument,
} from "../../../domain/spec-trace/assemble-trace-document.js";
import { summarizeMarkdown } from "../../../domain/spec-trace/summarize-markdown.js";
import { docStatusPill, type DocKind } from "../../../domain/spec-status.js";
import type { ListedDoc } from "./mirrored-docs-pg.js";
import type { AdrSummary, GlobalDocEntry, SpecSummary } from "./trace-port.js";

export function specSummaryOf(
  filePath: string,
  mirrored: { file: string | null; document: TraceDocument },
): SpecSummary {
  const { title, description, coverage } = mirrored.document;

  return {
    filePath,
    title,
    description,
    coverage,
    status: statusOf(filePath, mirrored.file, "spec"),
  };
}

export function adrSummaryOf(
  filePath: string,
  source: string | null,
): AdrSummary {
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

export function entriesOf(
  listed: ListedDoc[],
  kind: DocKind,
): GlobalDocEntry[] {
  return listed.map(({ repo, path, status }) => ({
    repo,
    filePath: path,
    status: kind === "adr" || basename(path) === "spec.md" ? status : null,
  }));
}

export function pathsOf(listed: ListedDoc[]): string[] {
  return listed.map((doc) => doc.path);
}
