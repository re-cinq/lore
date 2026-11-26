// A sample of specs compared between Dgraph and Utopia, and the result as the markdown a pull request records.

import type { TraceDocument } from "../../../domain/spec-trace/assemble-trace-document.js";
import {
  compareSpec,
  dgraphSpecTrace,
  type OrdinalDiff,
  type SpecComparison,
} from "../../../domain/utopia/trace-compare.js";
import { enforceTrue } from "../../../lib/enforce.js";
import type { DocsSource } from "../../../outbound/project/trace/mirrored-docs-pg.js";
import type { LagMeasure } from "./lag-probe.js";
import {
  statementIndexOf,
  utopiaSpecTrace,
  type SpecTraceReads,
  type UtopiaSpecTrace,
} from "./utopia-spec-trace.js";

export interface CompareDeps {
  reads: SpecTraceReads;
  /** Dgraph's `/trace/document` for the spec; null when Dgraph holds no such spec. */
  dgraphDocument: (path: string) => Promise<TraceDocument | null>;
}

export interface CompareRun extends StatementsSource {
  repo: string;
  kbId: string;
  specs: string[];
}

/** The repo's `test-coverage` source, which holds the specs' `stmt:` items, and whether it was read from Lore's record rather than taken as given. */
export interface StatementsSource {
  sourceId: string;
  sourceRecorded: boolean;
}

export interface CompareResult {
  specs: SpecComparison[];
  /** Specs Dgraph answered nothing for, which are left out of the comparison. */
  unknownToDgraph: string[];
}

export async function compareSpecs(
  deps: CompareDeps,
  run: CompareRun,
): Promise<CompareResult> {
  const index = await statementIndexOf(deps.reads, run.kbId);
  const result: CompareResult = { specs: [], unknownToDgraph: [] };
  const traces: UtopiaSpecTrace[] = [];

  for (const path of run.specs) {
    const document = await deps.dgraphDocument(path);

    if (!document) {
      result.unknownToDgraph.push(path);
      continue;
    }
    const utopia = await utopiaSpecTrace(deps.reads, { ...run, path }, index);

    traces.push(utopia);
    result.specs.push(compareSpec(path, dgraphSpecTrace(document), utopia));
  }
  enforceItemsRead(traces, run);

  return result;
}

/** A source given unchecked that holds none of the compared specs' `stmt:` items, such as the repo's `docs` source, reads every statement as deleted; so such a run whose statements all carry an ordinal no item of the source gives is refused rather than reported. A source read from Lore's record is the one the items are pushed to, and there the same answer is the difference the run exists to show: specs Utopia holds as deleted. */
function enforceItemsRead(
  traces: UtopiaSpecTrace[],
  { sourceId, sourceRecorded }: StatementsSource,
): void {
  if (sourceRecorded) {
    return;
  }
  const stated = traces.reduce((n, t) => n + t.statements.length, 0);
  const unstated = traces.reduce((n, t) => n + t.unstated, 0);

  enforceTrue(
    stated > 0 || unstated === 0,
    Error,
    `none of the ${unstated} statements Utopia holds for these specs reads back from source ${sourceId}: pass the repo's test-coverage source, or compare a spec that was not just deleted beside them`,
  );
}

/** Where Lore records the repo's `test-coverage` source, read when the run has a database; absent when it has none. */
export interface RecordedSource {
  source: DocsSource | null;
}

/** The source the run reads `stmt:` items from: the repo's `test-coverage` source as Lore records it, a `--source` given beside it only when it is that one; without a database, the `--source` given. */
export function statementsSourceOf(
  kbId: string,
  given: string | undefined,
  recorded?: RecordedSource,
): StatementsSource {
  const source = recorded ? recordedSourceIn(kbId, recorded.source) : given;

  enforceTrue(source, Error, NO_SOURCE);
  enforceTrue(
    !given || given === source,
    Error,
    `--source ${given} is not the repo's test-coverage source ${source}`,
  );

  return { sourceId: source, sourceRecorded: recorded !== undefined };
}

function recordedSourceIn(kbId: string, source: DocsSource | null): string {
  enforceTrue(
    source,
    Error,
    "Lore records no test-coverage source for the repo",
  );
  enforceTrue(
    source.kbId === kbId,
    Error,
    `Lore records the repo's test-coverage source in base ${source.kbId}, not ${kbId}`,
  );

  return source.sourceId;
}

const NO_SOURCE =
  "pass --source, the repo's test-coverage source, or set LORE_DB_HOST and the other LORE_DB_* settings to read it from Lore's record";

export function compareReport(
  result: CompareResult,
  lag: LagMeasure | null,
): string {
  const { specs } = result;
  const matching = specs.filter((spec) => spec.matches);

  return [
    `# Dgraph and Utopia, ${matching.length} of ${specs.length} specs agree`,
    ...specs.map(specSection),
    ...(result.unknownToDgraph.length
      ? [`Unknown to Dgraph: ${result.unknownToDgraph.join(", ")}`]
      : []),
    lagLine(lag),
  ].join("\n\n");
}

function specSection(spec: SpecComparison): string {
  const { dgraph, utopia } = spec.statements;

  return [
    `## ${spec.path}: ${spec.matches ? "agrees" : "differs"}`,
    `- statements: Dgraph ${dgraph.length}, Utopia ${utopia.length};${onlyIn(spec.statements) || " same ordinals"}`,
    `- untested, Dgraph: ${ordinals(spec.untested.dgraph)}`,
    `- lacking validated_by, Utopia: ${ordinals(spec.untested.utopia)}`,
    `- untested differences:${onlyIn(spec.untested) || " none"}; narrative in Dgraph: ${ordinals(spec.narrativeInUtopia)}`,
    `- violated: Dgraph ${ordinals(spec.violated.dgraph)}, Utopia ${ordinals(spec.violated.utopia)}`,
    ...spec.links.map(
      (diff) =>
        `- links of #${diff.ordinal}: only Dgraph [${diff.onlyDgraph.join("; ")}], only Utopia [${diff.onlyUtopia.join("; ")}]`,
    ),
  ].join("\n");
}

function onlyIn(diff: OrdinalDiff): string {
  const parts = [
    diff.onlyDgraph.length ? `only Dgraph ${ordinals(diff.onlyDgraph)}` : "",
    diff.onlyUtopia.length ? `only Utopia ${ordinals(diff.onlyUtopia)}` : "",
  ].filter(Boolean);

  return parts.length ? ` ${parts.join("; ")}` : "";
}

function ordinals(list: number[]): string {
  return list.length ? list.map((n) => `#${n}`).join(", ") : "none";
}

function lagLine(lag: LagMeasure | null): string {
  if (!lag) {
    return "Lag: not measured (run with --probe-lag).";
  }

  return lag.inDetailMs === null
    ? `Lag: ${lag.statement} did not show in entity detail before the timeout (found by name: ${lag.byNameMs ?? "no"} ms).`
    : `Lag: ${lag.statement} showed by name after ${lag.byNameMs} ms and in entity detail after ${lag.inDetailMs} ms.`;
}
