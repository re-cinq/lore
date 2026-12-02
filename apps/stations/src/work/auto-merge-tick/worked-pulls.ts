// What the floor's auto-merge runs say about a repository's pull requests: which one a run is working, and the newest settled run on each head.
import type { RunView } from "@re-cinq/lore-shared/floor/floor-client.js";
import { isOpen } from "@re-cinq/lore-shared/floor/floor-run-pages.js";
import { startValueOf } from "@re-cinq/lore-shared/floor/run-start-items.js";
import {
  headKey,
  type SettledRun,
  type WorkedPulls,
} from "./auto-merge-tick.js";

/** An open run holds its pull request; a settled run holds the head it was started on, the newest one winning. */
export function workedPullsOf(runs: readonly RunView[]): WorkedPulls {
  const named = oldestFirst(runs).flatMap(namedRun);
  const open = named.filter(({ run }) => isOpen(run)).map(({ url }) => url);

  return { open: new Set(open), settled: new Map(named.flatMap(settledOf)) };
}

interface NamedRun {
  run: RunView;
  url: string;
}

function namedRun(run: RunView): NamedRun[] {
  const url = startValueOf(run, "pr_url");

  return url ? [{ run, url }] : [];
}

function settledOf({ run, url }: NamedRun): [string, SettledRun][] {
  const head = headKey(url, startValueOf(run, "head_sha"));

  return run.finishedAt === null
    ? []
    : [[head, { id: run.id, finishedAt: run.finishedAt }]];
}

function oldestFirst(runs: readonly RunView[]): RunView[] {
  return [...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
