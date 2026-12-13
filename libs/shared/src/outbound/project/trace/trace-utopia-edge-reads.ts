// The reads the edge trace answers from (trace-utopia-edges.ts, trace-utopia-edge-coverage.ts), and how an end of an edge is resolved when it is read: a statement end by the name its reference gives, in its document's current text; a code end by the hash its reference gives, at the line the definition carrying it stands on now. An end's stored lines are the fallback for an edge without a reference, or one whose reference names nothing any more.

import type {
  TraceDocument,
  TraceStatement,
} from "../../../domain/spec-trace/assemble-trace-document.js";
import { resolveAnchorAmong } from "../../../domain/spec-trace/resolve-anchor-line.js";
import { statementLineSpans } from "../../../domain/spec-segment.js";
import type { LineSpanOf } from "../../../domain/spec-sentence-lines.js";
import type { EdgeLines } from "../../../domain/utopia/edges/edge-sets.js";
import type { StoredDefinition } from "../../../domain/utopia/test-coverage/stored-items.js";
import type { ReadEdge } from "../../utopia/utopia-edge-reads.js";
import type {
  LinkedStatement,
  LineSpan,
  StatementReach,
} from "../../spec-trace/statements-at.js";

/** A mirrored document's text and the document derived from it. */
export interface DerivedFile {
  file: string | null;
  document: TraceDocument;
}

export interface EdgeTraceReads {
  repo: string;
  /** The source's edges touching the named file, each name read once per call. */
  edgesOf(name: string): Promise<ReadEdge[]>;
  /** The statements of a document whose own lines meet `lines`, in ordinal order. */
  statementsAt(path: string, lines: EdgeLines): Promise<TraceStatement[]>;
  /** The statement of a document that `name` names in its current text; none for a name the text gives an acceptance criterion; null when the text has no statement of that name. */
  statementNamed(path: string, name: string): Promise<TraceStatement[] | null>;
  /** The first lines of the file's definitions whose declaration carries `hash`, as the mirror's code holds them now. */
  linesCarrying(path: string, hash: string): Promise<number[]>;
}

/** The definitions of a source file with the hash of each declaration line. */
export type DefinitionsOf = (
  path: string,
) => Promise<ReadonlyArray<Pick<StoredDefinition, "anchorHash" | "start">>>;

const OUTCOMES = new Set(["validated_by", "violated_by"]);

const NO_DEFINITIONS: DefinitionsOf = () => Promise.resolve([]);

/** A document's statements and their own lines by ordinal, computed once per document. */
interface PlacedDocument {
  statements: TraceStatement[];
  spans: LineSpanOf[];
}

export function edgeTraceReads(
  repo: string,
  read: (name: string) => Promise<ReadEdge[]>,
  fileOf: (path: string) => Promise<DerivedFile>,
  definitionsOf: DefinitionsOf = NO_DEFINITIONS,
): EdgeTraceReads {
  const placedOf = onceByKey((path) => path, placedReader(fileOf));

  return {
    repo,
    edgesOf: onceByKey((name) => name.toLowerCase(), read),
    statementsAt: async (path, lines) =>
      statementsMeeting(await placedOf(path), lines),
    statementNamed: async (path, name) =>
      statementsNamed(await placedOf(path), name),
    linesCarrying: async (path, hash) =>
      (await definitionsOf(path))
        .filter((definition) => definition.anchorHash === hash)
        .map((definition) => definition.start),
  };
}

/** The statements the edge's statement end names: the one its reference names in the document as it stands, else those its lines meet; none for an edge with neither. */
export async function statementsOfEdge(
  reads: EdgeTraceReads,
  edge: ReadEdge,
): Promise<TraceStatement[]> {
  const path = pathOf(reads, edge.subject.name);
  const named =
    edge.subject_ref === undefined
      ? null
      : await reads.statementNamed(path, edge.subject_ref);

  if (named !== null) {
    return named;
  }

  return edge.subject_lines ? reads.statementsAt(path, edge.subject_lines) : [];
}

/** The lines the edge's far end stands on now: a code link that cites its line by hash stands on the first line of the definition whose declaration carries the hash, nearest the line stored, as the item read places it (`resolveAnchorAmong`); every other end, and a hash no definition carries, on the lines stored. */
export async function objectLinesOf(
  reads: EdgeTraceReads,
  edge: ReadEdge,
): Promise<EdgeLines | null> {
  const hash =
    edge.predicate === "implemented_by" ? edge.object_ref : undefined;

  if (hash === undefined) {
    return edge.object_lines;
  }
  const carrying = await reads.linesCarrying(
    pathOf(reads, edge.object.name),
    hash,
  );
  const stored = edge.object_lines?.[0] ?? null;
  const line = resolveAnchorAmong({ line: stored, hash }, carrying);

  return line === null ? null : [line, line];
}

/** The file's edges of the relations `wanted` whose file end, where it stands now, meets the span. Only those edges' ends are resolved, so a read of one relation never waits on, or fails with, what another relation's edges cite. */
export async function edgesMeeting(
  reads: EdgeTraceReads,
  span: LineSpan,
  wanted: (edge: ReadEdge) => boolean,
): Promise<ReadEdge[]> {
  const file = nameOf(reads, span.file);
  const into = (await reads.edgesOf(file)).filter(
    (edge) => wanted(edge) && same(edge.object.name, file),
  );
  const lines = await Promise.all(
    into.map((edge) => objectLinesOf(reads, edge)),
  );

  return into.filter((_edge, index) => meets(lines[index], span));
}

/** The statements the edges' statement ends name, each as reached by `via`. */
export async function statementsOf(
  reads: EdgeTraceReads,
  edges: readonly ReadEdge[],
  via: StatementReach,
): Promise<LinkedStatement[]> {
  const statements = await Promise.all(
    edges.map((edge) => statementsOfEdge(reads, edge)),
  );

  return statements.flat().map((statement) => ({ text: statement.text, via }));
}

export function isOutcome(edge: ReadEdge): boolean {
  return OUTCOMES.has(edge.predicate);
}

/** An end with no lines relates the whole file, so it meets no span: a statement reaches a span through the lines it cites. */
function meets(lines: EdgeLines | null, span: LineSpan): boolean {
  return (
    lines !== null && lines[0] <= span.endLine && span.startLine <= lines[1]
  );
}

/** Utopia matches names without case, as a repository's owner may be written either way. */
export function same(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

export function nameOf(reads: EdgeTraceReads, path: string): string {
  return `${reads.repo}:${path}`;
}

export function pathOf(reads: EdgeTraceReads, name: string): string {
  return name.slice(reads.repo.length + 1);
}

/** A document's statements with their lines: `statementLineSpans` over its text gives the same ordinals its derived document gives them. */
function placedReader(fileOf: (path: string) => Promise<DerivedFile>) {
  return async (path: string): Promise<PlacedDocument> => {
    const { file, document } = await fileOf(path);

    return {
      statements: document.statements,
      spans: statementLineSpans(file ?? ""),
    };
  };
}

function statementsMeeting(
  { statements, spans }: PlacedDocument,
  [start, end]: EdgeLines,
): TraceStatement[] {
  const ordinals = new Set(
    spans.flatMap(({ line, endLine }, ordinal) =>
      line <= end && start <= endLine ? [ordinal] : [],
    ),
  );

  return statements.filter(({ ordinal }) => ordinals.has(ordinal));
}

/** A statement's id is the name its `stmt:` item gives it; an acceptance criterion's is that name with `-ac`, which the item read answers no statement for. */
function statementsNamed(
  { statements }: PlacedDocument,
  name: string,
): TraceStatement[] | null {
  const named = statements.filter(({ uid }) => same(uid, name));
  const criterion = statements.some(({ uid }) => same(uid, `${name}-ac`));

  return named.length > 0 || criterion ? named : null;
}

function onceByKey<T>(
  keyOf: (asked: string) => string,
  load: (asked: string) => Promise<T>,
): (asked: string) => Promise<T> {
  const known = new Map<string, Promise<T>>();

  return (asked) => {
    const key = keyOf(asked);
    const started = known.get(key) ?? load(asked);

    known.set(key, started);

    return started;
  };
}
