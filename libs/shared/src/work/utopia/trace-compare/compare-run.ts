// A sample of specs compared between Dgraph and Utopia, and the result as the markdown a pull request records.

import type { TraceDocument } from "../../../domain/spec-trace/assemble-trace-document.js";
import {
  compareSpec,
  dgraphSpecTrace,
  type OrdinalDiff,
  type SpecComparison,
} from "../../../domain/utopia/trace-compare.js";
import type { UtopiaGraphReads } from "../../../outbound/utopia/utopia-graph-reads.js";
import type { LagMeasure } from "./lag-probe.js";
import { statementIndexOf, utopiaSpecTrace } from "./utopia-spec-trace.js";

export interface CompareDeps {
  reads: UtopiaGraphReads;
  /** Dgraph's `/trace/document` for the spec; null when Dgraph holds no such spec. */
  dgraphDocument: (path: string) => Promise<TraceDocument | null>;
}

export interface CompareRun {
  repo: string;
  kbId: string;
  specs: string[];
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

  for (const path of run.specs) {
    const document = await deps.dgraphDocument(path);

    if (!document) {
      result.unknownToDgraph.push(path);
      continue;
    }
    const scope = { kbId: run.kbId, repo: run.repo, path };
    const utopia = await utopiaSpecTrace(deps.reads, scope, index);

    result.specs.push(compareSpec(path, dgraphSpecTrace(document), utopia));
  }

  return result;
}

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
