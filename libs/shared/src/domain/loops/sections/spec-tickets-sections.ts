// The spec tickets loop in the shared loop sections: one row per spec, from the line's newest runs.
import {
  isOpenRunStatus,
  isStoppedRun,
  type LoopRowFields,
  type LoopRun,
  type LoopRunsRead,
  type LoopSections,
} from "../loop-sections.js";
import { specNameOfRunKey } from "./spec-tickets-key.js";

export const SPEC_TICKETS_LINE = "spec-tickets";

/** Enough runs to hold a week of merged specs with their newest run each. */
const RUNS_READ = 40;

/** How far back Recently addressed looks. */
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

export interface TicketsRow extends LoopRowFields {
  /** The spec's directory name, `widgets` for `specs/widgets/spec.md`, or a skipped merge's `#12`. */
  ref: string;
  url: string | null;
  /** Why the run stopped, when it did not succeed, or why a merge started no run. */
  blocked: string | null;
}

/** Spec tickets in the shared loop sections: Current, a spec being split now; Parked, a spec whose newest run failed; Recently addressed, the specs ticketed in the last seven days and the merges that started no run. Backlog and Awaiting merge stay empty: the loop starts on a merge, and files issues rather than pull requests. */
export type SpecTickets = LoopSections<TicketsRow>;

/** A merged spec pull request that started no run, with why. */
export interface SkippedMerge {
  repo: string;
  prNumber: number;
  prUrl: string | null;
  title: string;
  reason: string;
  detail: string;
  createdAt: string;
}

export interface TicketsQueuesInput {
  /** Merges that started no run, read from the skips store. */
  skips: readonly SkippedMerge[];
  /** The line's newest runs, newest first. */
  runs: readonly LoopRun[];
  /** Runs started before this are not recent. */
  since: string;
}

export interface TicketsReads {
  runs: LoopRunsRead;
  /** Merges that started no run since the given time, newest first. */
  skips(since: string): Promise<readonly SkippedMerge[]>;
}

export async function readSpecTickets(
  reads: TicketsReads,
  now: Date,
): Promise<SpecTickets> {
  const since = new Date(now.getTime() - RECENT_MS).toISOString();
  const runs = await reads.runs({ line: SPEC_TICKETS_LINE, limit: RUNS_READ });
  const skips = await reads.skips(since);

  return ticketsQueues({ runs, since, skips });
}

export function ticketsQueues({
  runs,
  since,
  skips,
}: TicketsQueuesInput): SpecTickets {
  const perSpec = newestPerSpec(runs);

  return {
    current: perSpec.filter(({ run }) => isOpenRunStatus(run.status)).map(row),
    backlog: [],
    parked: perSpec.filter(({ run }) => isStoppedRun(run)).map(row),
    awaiting_merge: [],
    recent: perSpec
      .filter(({ run }) => run.outcome === "success" && run.created_at >= since)
      .map(row)
      .concat(skips.map(skippedRow))
      .sort((a, b) => b.created_at.localeCompare(a.created_at)),
  };
}

/** Every row the loop builds is dated, so Recently addressed sorts by its date. */
type DatedRow = TicketsRow & { created_at: string };

function skippedRow(skip: SkippedMerge): DatedRow {
  return {
    ref: `#${skip.prNumber}`,
    url: skip.prUrl,
    title: skip.title,
    state: "skipped",
    blocked: skip.detail,
    run_id: null,
    pipeline: null,
    created_at: skip.createdAt,
  };
}

/** A run with the spec its subject key names. */
interface SpecRun {
  spec: string;
  run: LoopRun;
}

/** Only a spec's newest run speaks for it: a failure a later merge's run made up for is history. A run whose key names no spec is not the loop's. */
function newestPerSpec(runs: readonly LoopRun[]): SpecRun[] {
  const perSpec = new Map<string, SpecRun>();

  for (const run of runs) {
    const spec = specNameOfRunKey(run.subject_key);

    if (spec !== null && !perSpec.has(spec)) {
      perSpec.set(spec, { spec, run });
    }
  }

  return [...perSpec.values()];
}

function row({ spec, run }: SpecRun): DatedRow {
  return {
    ref: spec,
    url: null,
    title: `specs/${spec}/spec.md`,
    state: run.status,
    blocked: isStoppedRun(run) ? run.reason : null,
    run_id: run.id,
    pipeline: run.pipeline,
    created_at: run.created_at,
  };
}
