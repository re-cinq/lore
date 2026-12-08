// Mirrors a code delta into the repo's Utopia knowledge base, one file at a time: each file parsed as the code ingest parses it, its items pushed four at a time as a document's are, and the parts the last push had and this one has not tombstoned; a deleted file's ledgered parts and its `code:<path>` are tombstoned. The source is swept once when anything was tombstoned.

import { extname } from "node:path";
import {
  codeFileItems,
  codeFileTombstones,
} from "../../../domain/utopia/test-coverage/code-statements.js";
import {
  tombstone,
  type StatementItem,
} from "../../../domain/utopia/statements.js";
import type { CodeSpan } from "../../../domain/code-span.js";
import { MAX_CODE_FILE_CHARS } from "../../spec-trace/project-code-file.js";
import { extractCodeSymbols } from "../../spec-trace/reference-extractor.js";
import type { KnowledgeCodeFile } from "../../../domain/knowledge-items.js";
import {
  combineKeyed,
  mirrorKeyedItems,
  pushItems,
  type KeyedOutcome,
  type LedgeredMirrorDeps,
  type MirrorOutcome,
} from "../push-items.js";
import { sweepOrOwe, type TestTombstoneDeps } from "./mirror-test-report.js";

export interface CodeDeltaInput {
  repo: string;
  files: Array<{ path: string; content: string }>;
}

/** A file past MAX_CODE_FILE_CHARS is skipped, as the graph projection skips it. Parsing runs one file at a time: each tree lives in the parser's wasm heap. */
export async function mirrorCodeFiles(
  deps: LedgeredMirrorDeps,
  input: CodeDeltaInput,
): Promise<MirrorOutcome> {
  const parseable = input.files.filter(
    (file) => file.content.length <= MAX_CODE_FILE_CHARS,
  );

  return combineKeyed(
    await mirrorEach(deps, parseable, async (file) =>
      mirrorKeyedItems(deps, codeKey(file.path), await fileItems(input, file)),
    ),
  );
}

/** {@link mirrorCodeFiles} for files already parsed, one outcome per `code:<path>`: what a knowledge layer's write takes. */
export function mirrorParsedCodeFiles(
  deps: LedgeredMirrorDeps,
  repo: string,
  files: readonly KnowledgeCodeFile[],
): Promise<KeyedOutcome[]> {
  return mirrorEach(deps, files, (file) =>
    mirrorKeyedItems(
      deps,
      codeKey(file.path),
      codeFileItems({ repo, ...file }),
    ),
  );
}

/** One mirror per file in turn, each file's outcome under its `code:<path>`; the source is swept once when any part was dropped. */
async function mirrorEach<File extends string | { path: string }>(
  deps: LedgeredMirrorDeps,
  files: readonly File[],
  mirror: (file: File) => Promise<{ outcome: MirrorOutcome; dropped: boolean }>,
): Promise<KeyedOutcome[]> {
  const keyed: KeyedOutcome[] = [];
  let dropped = false;

  for (const file of files) {
    const pushed = await mirror(file);

    keyed.push({ key: codeKey(pathOf(file)), outcome: pushed.outcome });
    dropped ||= pushed.dropped;
  }

  if (dropped) {
    await deps.sweepMissing();
  }

  return keyed;
}

function pathOf(file: string | { path: string }): string {
  return typeof file === "string" ? file : file.path;
}

async function fileItems(
  input: CodeDeltaInput,
  file: CodeDeltaInput["files"][number],
): Promise<StatementItem[]> {
  const parsed = await extractCodeSymbols(extname(file.path), file.content);

  return codeFileItems({
    repo: input.repo,
    path: file.path,
    ...parsed,
  });
}

function codeKey(path: string): string {
  return `code:${path}`;
}

/** Every part the ledger holds for a deleted file and its bare `code:<path>` are tombstoned, the ledger emptied for the files whose tombstones landed, and the source swept once; a sweep that fails is recorded as owed, as a test file's is, since the emptied rows no longer list the file for a retry. */
export async function tombstoneCodeFiles(
  deps: TestTombstoneDeps,
  paths: string[],
): Promise<MirrorOutcome> {
  return combineKeyed(await tombstoneCodeFilesByKey(deps, paths));
}

/** {@link tombstoneCodeFiles}, one outcome per `code:<path>`. */
export function tombstoneCodeFilesByKey(
  deps: TestTombstoneDeps,
  paths: readonly string[],
): Promise<KeyedOutcome[]> {
  const owing = { ...deps, sweepMissing: () => sweepOrOwe(deps) };

  return mirrorEach(owing, paths, (path) => tombstoneCodeFile(deps, path));
}

async function tombstoneCodeFile(
  deps: LedgeredMirrorDeps,
  path: string,
): Promise<{ outcome: MirrorOutcome; dropped: boolean }> {
  const ledgered = await deps.ledger.pushedFor(codeKey(path));
  const parts = ledgered.filter((id) => id !== codeKey(path)).map(tombstone);
  const outcome = await pushItems(deps, [
    ...codeFileTombstones([path]),
    ...parts,
  ]);

  if (outcome.failed.length === 0) {
    await deps.ledger.record(codeKey(path), []);
  }

  return { outcome, dropped: true };
}

/** Reads one file of the repo at a fixed commit, null when the commit holds no such file. */
export type ReadSourceFile = (path: string) => Promise<string | null>;

const SOURCE_READS = 8;

/** Each file's definitions as this mirror parses and names them, sorted by first line with the wider one first, read where no graph holds them: what names a test report's covered lines (utopia-graph-mirror FR9.4). A file that is gone, cannot be read, is past MAX_CODE_FILE_CHARS or defines nothing is left out. Files are read eight at a time and each batch parsed one file at a time before the next is read, so at most eight texts are held at once and only their definitions are kept. */
export async function sourceDefinitionsOf(
  read: ReadSourceFile,
  filePaths: readonly string[],
): Promise<Map<string, CodeSpan[]>> {
  const paths = [...new Set(filePaths)];
  const definitions = new Map<string, CodeSpan[]>();

  for (let from = 0; from < paths.length; from += SOURCE_READS) {
    const batch = paths.slice(from, from + SOURCE_READS);

    await addBatchDefinitions(definitions, read, batch);
  }

  return definitions;
}

/** Reads one batch together, then parses it one file at a time, keeping only the spans of each. */
async function addBatchDefinitions(
  definitions: Map<string, CodeSpan[]>,
  read: ReadSourceFile,
  batch: string[],
): Promise<void> {
  const sources = await Promise.all(
    batch.map(async (path) => ({
      path,
      source: parseable(await readOrNull(read, path)),
    })),
  );

  for (const { path, source } of sources) {
    const spans = await definitionSpans(path, source);

    if (spans.length > 0) {
      definitions.set(path, spans);
    }
  }
}

/** A read that rejects counts as a file that cannot be read: that file is covered whole and the rest of the report keeps its definitions. */
function readOrNull(
  read: ReadSourceFile,
  path: string,
): Promise<string | null> {
  return read(path).catch(() => null);
}

/** A text past MAX_CODE_FILE_CHARS is dropped as soon as it is read: it is never parsed. */
function parseable(source: string | null): string | null {
  return source !== null && source.length <= MAX_CODE_FILE_CHARS
    ? source
    : null;
}

async function definitionSpans(
  path: string,
  source: string | null,
): Promise<CodeSpan[]> {
  if (source === null) {
    return [];
  }
  const { symbols } = await extractCodeSymbols(extname(path), source);

  return symbols
    .map((symbol) => ({
      symbol: symbol.name,
      start: symbol.startLine,
      end: symbol.endLine,
    }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
}
