// Every trace read under `both`: Dgraph answers at once, Utopia is asked the same in the background within a time limit, and every difference between the two answers is reported. Utopia never delays or fails a read.

import type {
  LinkedStatement,
  LineSpan,
} from "../../spec-trace/statements-at.js";
import {
  comparableCallers,
  comparableCoveringTests,
  comparableDocument,
  comparableEntries,
  comparableGraph,
  comparableGraphContext,
  comparablePaths,
  comparableRing,
  comparableSource,
  comparableStatementsAt,
  comparableSummaries,
  differencesBetween,
} from "./trace-comparable.js";
import { ranksOf, specsToRank } from "./trace-statement-ranks.js";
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
  TraceDocument,
  TracePort,
} from "./trace-port.js";

/** One difference between the two stores' answers to one read. */
export interface TraceDifference {
  read: keyof TracePort;
  /** The repo and path the read named, `*` for a read across every repo. */
  scope: string;
  difference: string;
}

export type ReportDifference = (difference: TraceDifference) => void;

export function warnDifference({
  read,
  scope,
  difference,
}: TraceDifference): void {
  console.warn(
    `[trace] lore and utopia differ on ${read} ${scope}: ${difference}`,
  );
}

/** How long the background comparison waits for Utopia before it reports a timeout. */
export const UTOPIA_COMPARE_TIMEOUT_MS = 10_000;

export interface ComparedTraceOptions {
  report?: ReportDifference;
  timeoutMs?: number;
}

/** Utopia's answer, or the one line that says why there is none. */
type UtopiaOutcome<T> = { answer: T } | { failure: string };

interface Ask<T> {
  read: keyof TracePort;
  scope: string;
  answer(port: TracePort): Promise<T>;
  comparable(answer: T): unknown;
  /** Both answers made comparable together, when what one is compared on depends on the other's. */
  comparables?(lore: T, utopia: T): Promise<[unknown, unknown]>;
}

export class ComparedTrace implements TracePort {
  private readonly report: ReportDifference;
  private readonly timeoutMs: number;
  private readonly pending = new Set<Promise<void>>();

  constructor(
    private readonly lore: TracePort,
    private readonly utopia: TracePort,
    options: ComparedTraceOptions = {},
  ) {
    this.report = options.report ?? warnDifference;
    this.timeoutMs = options.timeoutMs ?? UTOPIA_COMPARE_TIMEOUT_MS;
  }

  /** Settles once every comparison started so far has reported its differences. */
  async comparisons(): Promise<void> {
    await Promise.all([...this.pending]);
  }

  listSpecs(repo: string): Promise<string[]> {
    return this.compare({
      read: "listSpecs",
      scope: repo,
      answer: (port) => port.listSpecs(repo),
      comparable: comparablePaths,
    });
  }

  listAdrs(repo: string): Promise<string[]> {
    return this.compare({
      read: "listAdrs",
      scope: repo,
      answer: (port) => port.listAdrs(repo),
      comparable: comparablePaths,
    });
  }

  specSummaries(repo: string): Promise<SpecSummary[]> {
    return this.compare({
      read: "specSummaries",
      scope: repo,
      answer: (port) => port.specSummaries(repo),
      comparable: comparableSummaries,
    });
  }

  adrSummaries(repo: string): Promise<AdrSummary[]> {
    return this.compare({
      read: "adrSummaries",
      scope: repo,
      answer: (port) => port.adrSummaries(repo),
      comparable: comparableSummaries,
    });
  }

  document(repo: string, filePath: string): Promise<TraceDocument> {
    return this.compare({
      read: "document",
      scope: `${repo} ${filePath}`,
      answer: (port) => port.document(repo, filePath),
      comparable: comparableDocument,
    });
  }

  source(repo: string, filePath: string): Promise<string | null> {
    return this.compare({
      read: "source",
      scope: `${repo} ${filePath}`,
      answer: (port) => port.source(repo, filePath),
      comparable: comparableSource,
    });
  }

  graph(repo: string, filePath?: string): Promise<SpecGraph> {
    return this.compare({
      read: "graph",
      scope: `${repo} ${filePath ?? "*"}`,
      answer: (port) => port.graph(repo, filePath),
      comparable: comparableGraph,
      comparables: (lore, utopia) => this.rankedGraphs(repo, lore, utopia),
    });
  }

  /** Two graphs made comparable, their statements with the same words told apart by their rank in the whole document: the Utopia graph carries it, and Dgraph's documents are read, a few at a time, only for the specs that need it. */
  private async rankedGraphs(
    repo: string,
    lore: SpecGraph,
    utopia: SpecGraph,
  ): Promise<[unknown, unknown]> {
    const ranks = await ranksOf(specsToRank(lore, utopia), (path) =>
      this.lore.document(repo, path),
    );

    return [comparableGraph(lore, ranks), comparableGraph(utopia)];
  }

  ring(repo: string, filePath: string): Promise<SpecRing> {
    return this.compare({
      read: "ring",
      scope: `${repo} ${filePath}`,
      answer: (port) => port.ring(repo, filePath),
      comparable: comparableRing,
    });
  }

  allSpecs(): Promise<GlobalDocEntry[]> {
    return this.compare({
      read: "allSpecs",
      scope: "*",
      answer: (port) => port.allSpecs(),
      comparable: comparableEntries,
    });
  }

  allAdrs(): Promise<GlobalDocEntry[]> {
    return this.compare({
      read: "allAdrs",
      scope: "*",
      answer: (port) => port.allAdrs(),
      comparable: comparableEntries,
    });
  }

  statementsAt(repo: string, span: LineSpan): Promise<LinkedStatement[]> {
    return this.compare({
      read: "statementsAt",
      scope: `${repo} ${span.file}:${span.startLine}-${span.endLine}`,
      answer: (port) => port.statementsAt(repo, span),
      comparable: comparableStatementsAt,
    });
  }

  testsCovering(repo: string, target: CoverageTarget): Promise<CoveringTest[]> {
    const ranges = (target.ranges ?? []).map((range) => range.join("-"));

    return this.compare({
      read: "testsCovering",
      scope: [`${repo} ${target.file}`, ranges.join(",")].join(" ").trim(),
      answer: (port) => port.testsCovering(repo, target),
      comparable: comparableCoveringTests,
    });
  }

  callers(
    repo: string,
    symbol: string,
    direction: CallDirection,
  ): Promise<CodeCaller[]> {
    return this.compare({
      read: "callers",
      scope: `${repo} ${symbol} ${direction}`,
      answer: (port) => port.callers(repo, symbol, direction),
      comparable: comparableCallers,
    });
  }

  graphContext(
    repo: string,
    opts?: { limit?: number },
  ): Promise<GraphContextBlock> {
    return this.compare({
      read: "graphContext",
      scope: repo,
      answer: (port) => port.graphContext(repo, opts),
      comparable: comparableGraphContext,
    });
  }

  /** Dgraph answers the coverage reads under `both`, so its stamp is the baseline; a mirror that recorded another commit is reported. */
  coverageBaseline(repo: string): Promise<CoverageBaseline> {
    return this.compare({
      read: "coverageBaseline",
      scope: repo,
      answer: (port) => port.coverageBaseline(repo),
      comparable: (baseline) => baseline.commit,
    });
  }

  /** Dgraph's answer, or its failure, as soon as Dgraph gives it; Utopia's answer is compared in the background, from a later turn of the event loop, so even a Utopia answer that came first never delays the caller. */
  private async compare<T>(ask: Ask<T>): Promise<T> {
    const utopia = settledWithin(
      Promise.resolve().then(() => ask.answer(this.utopia)),
      this.timeoutMs,
    );
    const lore = await ask.answer(this.lore);

    this.track(
      laterTurn().then(() => this.reportDifferences(ask, lore, utopia)),
    );

    return lore;
  }

  private async reportDifferences<T>(
    ask: Ask<T>,
    lore: T,
    utopia: Promise<UtopiaOutcome<T>>,
  ): Promise<void> {
    const outcome = await utopia;
    const differences =
      "failure" in outcome
        ? [outcome.failure]
        : await comparedOrFailed(ask, lore, outcome.answer);

    for (const difference of differences) {
      this.report({ read: ask.read, scope: ask.scope, difference });
    }
  }

  private track(comparison: Promise<void>): void {
    const settled = comparison.catch((failure: unknown) => {
      console.warn(
        `[trace] comparing lore and utopia failed: ${messageOf(failure)}`,
      );
    });

    this.pending.add(settled);
    void settled.finally(() => this.pending.delete(settled));
  }
}

/** Every difference between the two answers, or the one line that says why they could not be compared, such as a document read that ranking a graph needed. */
function comparedOrFailed<T>(
  ask: Ask<T>,
  lore: T,
  utopia: T,
): Promise<string[]> {
  const comparables = ask.comparables
    ? ask.comparables(lore, utopia)
    : Promise.resolve([ask.comparable(lore), ask.comparable(utopia)] as const);

  return comparables.then(
    ([loreSide, utopiaSide]) => differencesBetween(loreSide, utopiaSide),
    (failure: unknown) => [`comparing failed: ${messageOf(failure)}`],
  );
}

/** Utopia's answer or failure, or a timeout once `ms` passed; never rejects. */
function settledWithin<T>(
  answer: Promise<T>,
  ms: number,
): Promise<UtopiaOutcome<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<UtopiaOutcome<T>>((resolve) => {
    timer = setTimeout(
      () => resolve({ failure: `utopia did not answer within ${ms} ms` }),
      ms,
    );
    timer.unref();
  });
  const settled = answer.then(
    (value): UtopiaOutcome<T> => ({ answer: value }),
    (failure: unknown) => ({ failure: `utopia failed: ${messageOf(failure)}` }),
  );

  return Promise.race([settled, late]).finally(() => clearTimeout(timer));
}

function laterTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
