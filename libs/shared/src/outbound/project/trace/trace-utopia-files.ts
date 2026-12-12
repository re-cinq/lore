// One repo's mirrored documents as the trace reads them: a document derived from its `doc:` text, and a statement found by the name its `stmt:` item gives it.

import {
  assembleTraceDocument,
  type TraceDocument,
} from "../../../domain/spec-trace/assemble-trace-document.js";
import type { ReportedRun } from "../../../domain/utopia/docs/mirrored-links.js";
import {
  fileOfDocText,
  mirroredTraceDocument,
} from "../../../domain/utopia/docs/mirrored-trace-document.js";
import { statementPathOf } from "../../../domain/utopia/names.js";
import { placingOf } from "./trace-utopia-placing.js";
import type { UtopiaCodeGraph } from "./utopia-code-graph.js";

/** What one repo's document reads share: where its docs live, the ADRs it holds, its newest test report, and, for a read that shows a code link's line, the mirror's code. */
export interface RepoContext {
  repo: string;
  adrPaths: string[];
  run: ReportedRun | undefined;
  fetchText(path: string): Promise<string | null>;
  /** A spec as it stood at a commit; each document asks once per commit its report's anchors name, and a call of the port derives each document once. */
  specAt(path: string, commit: string): Promise<string | null>;
  code: UtopiaCodeGraph | null;
}

/** The document a path names, with its file when Utopia holds it. */
export interface MirroredFile {
  file: string | null;
  document: TraceDocument;
}

const DOC_KIND = /^File: [^\n]*\nRepository: [^\n]*\nKind: ([a-z]+)\n/;

/** The file without the lines that say where it lives, or null when Utopia holds no such document. */
export async function sourceOf(
  reader: Pick<RepoContext, "fetchText">,
  path: string,
): Promise<string | null> {
  const text = await reader.fetchText(path);

  return text === null ? null : fileOfDocText(text);
}

/** A spec's document derived from its text; any other path reads as the empty document Dgraph answers for a spec it does not hold. */
export async function mirroredFile(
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
export function statementLookup(context: RepoContext, code: UtopiaCodeGraph) {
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
