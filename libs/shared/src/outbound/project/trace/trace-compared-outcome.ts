// What comes of comparing one trace read under `both`: Utopia's answer within the time limit or the reason there is none, and the differences between the two answers made comparable.

import type { TraceComparisonOutcome } from "../../otel/trace-metrics.js";
import { differencesBetween } from "./trace-comparable.js";
import type { TracePort } from "./trace-port.js";

export interface Ask<T> {
  read: keyof TracePort;
  scope: string;
  answer(port: TracePort): Promise<T>;
  comparable(answer: T): unknown;
  /** Both answers made comparable together, when what one is compared on depends on the other's. */
  comparables?(lore: T, utopia: T): Promise<[unknown, unknown]>;
}

/** What came of comparing one read, and the lines that say how the answers differ or why they were not compared. */
export interface Compared {
  outcome: TraceComparisonOutcome;
  differences: string[];
}

/** Utopia's answer, or why there is none to compare. */
export type UtopiaOutcome<T> = { answer: T } | Compared;

/** Every difference between the two answers, or the one line that says why they could not be compared, such as a document read that ranking a graph needed. */
export function comparedOrFailed<T>(
  ask: Ask<T>,
  lore: T,
  utopia: T,
): Promise<Compared> {
  const comparables = ask.comparables
    ? ask.comparables(lore, utopia)
    : Promise.resolve([ask.comparable(lore), ask.comparable(utopia)] as const);

  return comparables.then(
    ([loreSide, utopiaSide]) =>
      differing(differencesBetween(loreSide, utopiaSide)),
    (failure: unknown) => ({
      outcome: "compare_failed" as const,
      differences: [`comparing failed: ${messageOf(failure)}`],
    }),
  );
}

function differing(differences: string[]): Compared {
  return {
    outcome: differences.length > 0 ? "different" : "same",
    differences,
  };
}

/** A scope leads with the repo the read named, or is `*` for a read across every repo. */
export function repoOfScope(scope: string): string {
  return scope.split(" ", 1)[0] ?? scope;
}

/** Utopia's answer or failure, or a timeout once `ms` passed; never rejects. */
export function settledWithin<T>(
  answer: Promise<T>,
  ms: number,
): Promise<UtopiaOutcome<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<UtopiaOutcome<T>>((resolve) => {
    timer = setTimeout(() => resolve(timedOut(ms)), ms);
    timer.unref();
  });
  const settled = answer.then(
    (value): UtopiaOutcome<T> => ({ answer: value }),
    (failure: unknown): UtopiaOutcome<T> => ({
      outcome: "utopia_failed",
      differences: [`utopia failed: ${messageOf(failure)}`],
    }),
  );

  return Promise.race([settled, late]).finally(() => clearTimeout(timer));
}

function timedOut(ms: number): Compared {
  return {
    outcome: "utopia_timeout",
    differences: [`utopia did not answer within ${ms} ms`],
  };
}

export function laterTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
