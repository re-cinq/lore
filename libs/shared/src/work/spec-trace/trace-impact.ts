/** trace-impact — deterministic, zero-LLM PR-diff impact, read through the trace port so it answers under every `LORE_TRACE_BACKEND`: a changed file couples to the statements linked to it or covered through it, a changed spec to the statements whose text it edited. Whether a diff removes a statement's only coverage is not read: that needs every statement's whole coverage footprint, which the port does not serve. */

import type { TracePort } from "../../outbound/project/trace/trace-port.js";
import { mergeStatements, type ImpactStatement } from "./impact-statement.js";
import { specFileImpact } from "./impact-statement-delta.js";
import {
  coupledStatements,
  fileCoupling,
  type CouplingContext,
  type KeyedStatement,
} from "./impact-coupled.js";
import type {
  ChangedRange,
  ImpactBaseline,
  ImpactOptions,
  ImpactReport,
  SkipReason,
} from "./impact-types.js";

export { parseRanges } from "../../domain/spec-trace/line-range.js";
export type {
  ImpactStatement,
  Evidence,
  ChangeKind,
} from "./impact-statement.js";
export type {
  ChangedRange,
  SkipReason,
  OrphanStatement,
  ChangedDoc,
  ImpactOptions,
  ImpactBaseline,
  ImpactReport,
  ImpactAnnotation,
} from "./impact-types.js";
export { buildImpactComment, IMPACT_COMMENT_MARKER } from "./impact-comment.js";
export { buildImpactAnnotations } from "./impact-annotations.js";

/** A report that found nothing, for the two cases where nothing COULD be found: no graph to read, and a client whose diff is too coarse to trust. Both report `ok`-shaped emptiness rather than an error — the caller annotates a PR with it, and an empty annotation is the honest answer. */
const EMPTY_IMPACT = {
  status: "ok",
  statements: [],
  orphaned: [],
  testSelectors: [],
} satisfies Partial<ImpactReport>;

const NO_BASELINE: ImpactBaseline = { commit: null, at: null };

/** The impact of a diff, or `unavailable` when no store can be read. */
export async function computeImpact(
  trace: TracePort | null,
  repo: string,
  changed: ChangedRange[],
  options: ImpactOptions = {},
): Promise<ImpactReport> {
  if (!trace) {
    return { ...EMPTY_IMPACT, status: "unavailable" };
  }

  if ((options.protocol ?? 1) < 2) {
    return legacyClientImpact();
  }

  return assembleImpactReport(
    await gatherImpact(trace, repo, changed, options),
  );
}

/** A protocol-1 client diffed against the base-branch tip, so its file list carries everything merged to base since branch point; suppress rather than publish. */
function legacyClientImpact(): ImpactReport {
  return {
    ...EMPTY_IMPACT,
    protocol: 1,
    skipped: [{ path: "*", reason: "legacy-client" }],
  };
}

interface ImpactAssembly {
  options: ImpactOptions;
  changed: ChangedRange[];
  baseline: ImpactBaseline;
  code: CodeImpact;
  doc: {
    raw: KeyedStatement[];
    newStatements: number;
    changedWithoutTests: number;
  };
  docsCount: number;
}

/** Everything the report is assembled from: the coupled statements read once, and only for a diff that changes something, then code-side and doc-side. */
async function gatherImpact(
  trace: TracePort,
  repo: string,
  changed: ChangedRange[],
  options: ImpactOptions,
): Promise<ImpactAssembly> {
  const baseline = options.baseline ?? NO_BASELINE;
  const docs = options.docs ?? [];
  const reads = changed.length + docs.length;
  const statements = reads ? await coupledStatements(trace, repo) : [];
  const context: CouplingContext = { trace, repo, statements };
  const code = await codeImpact(
    context,
    changed,
    coordinatesOf(options, baseline),
  );
  const doc = await docImpact(context, docs);

  return { options, changed, baseline, code, doc, docsCount: docs.length };
}

/** Everything the code-side sweep learned: coupled statements, and the files whose coordinates could not be trusted. */
interface CodeImpact {
  raw: KeyedStatement[];
  skipped: { path: string; reason: SkipReason }[];
  withGraphData: number;
}

async function codeImpact(
  context: CouplingContext,
  changed: ChangedRange[],
  coordinates: Coordinates,
): Promise<CodeImpact> {
  const result: CodeImpact = { raw: [], skipped: [], withGraphData: 0 };

  for (const file of changed) {
    await accumulateFileImpact(context, { file, coordinates }, result);
  }

  return result;
}

/** Runs one changed file against the coupled statements and folds its findings into `result` in place. `baseRanges` (diff old-side) matches stored coordinates only when the file is byte-identical at both commits — what `aligned` records. */
async function accumulateFileImpact(
  context: CouplingContext,
  read: FileRead,
  result: CodeImpact,
): Promise<void> {
  const reason = skipReason(read);
  const found = await fileCoupling(context, read.file, {
    aligned: reason === null,
  });

  if (reason) {
    result.skipped.push({ path: read.file.path, reason });
  }

  if (found.length) {
    result.withGraphData += 1;
  }
  result.raw.push(...found);
}

/** The baseline the store holds its coverage at, whether the client aligned its files against another one, and the files whose definitions the store mirrored after it. */
interface Coordinates {
  baselineCommit: string | null;
  moved: boolean;
  movedFiles: Set<string>;
}

/** One changed file and the coordinates it is compared in. */
interface FileRead {
  file: ChangedRange;
  coordinates: Coordinates;
}

/** Why a file's line-precise lookup is skipped, or null when its old-side lines are the store's. */
function skipReason({ file, coordinates }: FileRead): SkipReason | null {
  if (!coordinates.baselineCommit) {
    return "no-baseline";
  }

  if (coordinates.moved) {
    return "baseline-moved";
  }

  if (file.aligned !== true) {
    return "unaligned";
  }

  return coordinates.movedFiles.has(file.path) ? "code-moved" : null;
}

/** A client that names the commit it aligned against, and names another than the store's, aligned its files in coordinates the store no longer holds. */
function coordinatesOf(
  options: ImpactOptions,
  baseline: ImpactBaseline,
): Coordinates {
  const sent = options.clientBaseline;

  return {
    baselineCommit: baseline.commit,
    moved: sent !== undefined && (sent ?? null) !== baseline.commit,
    movedFiles: new Set(baseline.movedFiles ?? []),
  };
}

/** Doc-side: a changed spec couples through statement identity, not lines, so this runs regardless of the diff's coordinates. */
async function docImpact(
  { trace, repo, statements }: CouplingContext,
  docs: NonNullable<ImpactOptions["docs"]>,
) {
  const raw: KeyedStatement[] = [];
  let newStatements = 0;
  let changedWithoutTests = 0;

  for (const doc of docs) {
    const impact = await specFileImpact(trace, repo, doc, statements);

    newStatements += impact.added;
    changedWithoutTests += impact.changedWithoutTests;
    raw.push(...impact.statements);
  }

  return { raw, newStatements, changedWithoutTests };
}

function assembleImpactReport(assembly: ImpactAssembly): ImpactReport {
  const { options, changed, baseline, code, doc } = assembly;
  const statements = withTestsTouched([...code.raw, ...doc.raw], changed);

  return {
    status: "ok",
    protocol: options.protocol,
    coordinates: code.skipped.length ? "unverified" : "aligned",
    ...(code.skipped.length ? { skipped: code.skipped } : {}),
    statements,
    orphaned: [],
    testSelectors: testSelectorsOf(statements),
    ...graphCommitOf(baseline),
    examined: examinedOf(assembly),
  };
}

/** The signal a reviewer acts on: did this PR touch the tests that hold the statement up, or only the thing they were holding? */
function withTestsTouched(
  statements: KeyedStatement[],
  changed: ChangedRange[],
): ImpactStatement[] {
  const changedPaths = new Set(changed.map((file) => file.path));

  return mergeStatements(statements).map((stmt) => ({
    ...stmt,
    testsTouched: stmt.tests.some((test) => changedPaths.has(test.file)),
  }));
}

/** The distinct test files a run would have to execute to re-check every coupled statement. */
function testSelectorsOf(statements: ImpactStatement[]): string[] {
  return [...new Set(statements.flatMap((s) => s.tests.map((t) => t.file)))];
}

/** Which commit the graph was last projected at, when it is known. A report against an unprojected graph says so by omission rather than by naming a commit it did not read. */
function graphCommitOf(baseline: ImpactAssembly["baseline"]) {
  return baseline.commit
    ? { graphCommit: baseline.commit, graphCommitAt: baseline.at ?? undefined }
    : {};
}

/** What the sweep actually looked at, so an empty report can say so instead of reading as a clean bill of health. */
function examinedOf(assembly: ImpactAssembly) {
  const { changed, code, doc, docsCount } = assembly;

  return {
    files: changed.length,
    withGraphData: code.withGraphData,
    docs: docsCount,
    newStatements: doc.newStatements,
    changedWithoutTests: doc.changedWithoutTests,
    skipped: skippedApart(assembly),
  };
}

/** The skipped paths no route coupled, leaving out the ones read as a spec/ADR, which the docs count already holds: each path is counted in one group only. */
function skippedApart({ options, code }: ImpactAssembly): number {
  const docs = new Set((options.docs ?? []).map((doc) => doc.path));
  const coupled = new Set(code.raw.map((stmt) => stmt.changedFile));
  const paths = new Set(code.skipped.map((skip) => skip.path));

  return [...paths].filter((path) => !docs.has(path) && !coupled.has(path))
    .length;
}
