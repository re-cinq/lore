// What a settled implementation-loop run on the external floor owes its ticket. The rules are the ones a run Lore's own Floor walked is settled by (`handleLoopRunClosed`): this file only reads a floor run as the run and the visits those rules take.
import { parsePullRequestUrl } from "@re-cinq/lore-sdk/station";
import { githubHost } from "@re-cinq/lore-shared/github-host.js";
import type { Handle } from "@re-cinq/floor-station";
import type { FloorClient, RunView, VisitView } from "@re-cinq/floor-client";
import {
  isPlanTaskBacklog,
  LOOP_LINE,
} from "@re-cinq/lore-shared/backlog/floor-loop.js";
import {
  isInfraFailure,
  type InfraFailureCountInput,
} from "@re-cinq/lore-shared/backlog/loop-infra-deferral.js";
import {
  handleLoopRunClosed,
  type ClosedLoopRun,
  type LoopRunClosedDeps,
  type StationVisit,
} from "@re-cinq/lore-shared/backlog/loop-run-closed.js";
import { DOD_RESOLVED_PREFIX } from "@re-cinq/lore-shared/dod-verdict.js";
import {
  loreRepoOf,
  parseGitRef,
} from "@re-cinq/lore-shared/floor/floor-items.js";
import { classifyError } from "@re-cinq/lore-shared/lib/error-classify.js";
import type { RunsOf } from "@re-cinq/lore-shared/project/runs/runs.js";
import type { RunGraph } from "@re-cinq/lore-shared/project/assembly-runs/run-graph.js";
import { startValueOf } from "./run-settled.js";

/** A floor run as the loop's settling rules take it. */
export interface FloorLoopRun {
  run: ClosedLoopRun;
  visits: StationVisit[];
  outcome: string;
}

export interface SettleLoopDeps {
  run(runId: string): Promise<RunView | null>;
  visits(runId: string): Promise<VisitView[]>;
  /** Whether this run's task already settled as `merged` by the merge-success path (which can settle a task the floor still thinks is in flight) — re-running the floor's own verdict over it could re-block or re-park an already-done ticket. `completed`/`failed`, the two statuses `settlingTasks` itself just wrote moments before this runs on every ordinary settle, must NOT count here, or no run would ever reach `handleLoopRunClosed`. */
  isTaskMerged(taskId: string): Promise<boolean>;
  /** The ports the settling rules write through, for one settled run. */
  closed(settled: FloorLoopRun): LoopRunClosedDeps;
  publishProgress?(run: RunView, visits: readonly VisitView[]): Promise<void>;
}

/** Settles the ticket of a loop run, then lets the wrapped station do its own part. */
export function settlingLoopTickets(
  deps: SettleLoopDeps,
  next: Handle,
): Handle {
  return async (brief, tools) => {
    if (brief.needs.line_id === LOOP_LINE) {
      await settleTicket(deps, brief.needs.run_id);
    }

    return next(brief, tools);
  };
}

async function settleTicket(
  deps: SettleLoopDeps,
  runId: string,
): Promise<void> {
  const run = await deps.run(runId);

  if (!run) {
    return;
  }
  const visits = await deps.visits(runId);

  await publishSettledCheck(deps, run, visits);
  await closeLoopTicket(deps, run, visits);
}

async function closeLoopTicket(
  deps: SettleLoopDeps,
  run: RunView,
  visits: VisitView[],
): Promise<void> {
  const settled = closedLoopRunOf(run, visits);

  if (settled.run.taskId && (await deps.isTaskMerged(settled.run.taskId))) {
    return;
  }

  await handleLoopRunClosed(
    settled.run,
    settled.outcome,
    run.reason ?? undefined,
    deps.closed(settled),
  );
}

async function publishSettledCheck(
  deps: SettleLoopDeps,
  run: RunView,
  visits: readonly VisitView[],
): Promise<void> {
  try {
    await deps.publishProgress?.(run, visits);
  } catch (err) {
    console.warn(`[loop-progress] settle publish failed: ${String(err)}`);
  }
}

/** The two node types the settling rules look for. The floor's line has no retrospective; its `done` marker stands where one was. */
const LOOP_GRAPH: RunGraph = {
  name: LOOP_LINE,
  entry: "dod",
  exit: "done",
  nodes: [
    {
      id: "await-pr",
      type: "pr_review",
      station: null,
      station_inherited: false,
    },
    {
      id: "done",
      type: "retrospective",
      station: null,
      station_inherited: false,
    },
  ],
  edges: [],
};

const FLOOR_SUCCESS = "success";
/** What Lore's own Floor calls a run that reached its exit. */
const COMPLETED = "completed";
const REACHED_EXIT: StationVisit = {
  nodeId: "done",
  iteration: 1,
  outcome: "success",
};

export function closedLoopRunOf(
  run: RunView,
  visits: VisitView[],
): FloorLoopRun {
  const reachedExit = run.outcome === FLOOR_SUCCESS;
  const read = visits.map(stationVisitOf);

  return {
    run: ticketRunOf(run, visits),
    visits: reachedExit ? [...read, REACHED_EXIT] : read,
    outcome: reachedExit ? COMPLETED : (run.outcome ?? "error"),
  };
}

function ticketRunOf(run: RunView, visits: VisitView[]): ClosedLoopRun {
  return {
    id: run.id,
    repo: loreRepoOf(run.repo),
    blueprintName: run.lineId,
    taskId: startValueOf(run, "task_id") ?? null,
    branch: branchOf(run),
    lineHash: run.lineHash,
    args: pullRequestOf(visits),
    graph: LOOP_GRAPH,
    source: sourceOf(run),
  };
}

/** A plan's task is told from a backlog ticket by the value its run is keyed on. */
function sourceOf(run: RunView): ClosedLoopRun["source"] {
  return isPlanTaskBacklog(startValueOf(run, "backlog")) ? "plan" : "backlog";
}

function branchOf(run: RunView): string | null {
  const ref = startValueOf(run, "repo");

  return ref?.includes("@") ? parseGitRef(ref).branch : null;
}

/** The pull request `open-pr` produced, as the run args the rules read it from. */
function pullRequestOf(visits: VisitView[]): Record<string, unknown> {
  const url = visits
    .flatMap(({ report }) => report?.produced?.pr_url ?? [])
    .at(-1);

  return url
    ? {
        pr_url: url,
        pr_number: parsePullRequestUrl(url, githubHost()).prNumber,
      }
    : {};
}

function stationVisitOf({
  nodeId,
  iteration,
  report,
}: VisitView): StationVisit {
  return {
    nodeId,
    iteration,
    outcome: report?.outcome ?? null,
    failureDetail: detailOf(report),
    failureClass: report?.error ? classOf(report.error) : null,
  };
}

/** A visit's own words about why it stopped, in the order a ticket's reader needs them. */
const BLOCKED_VALUES = [
  "dod_blocked",
  "tdd_blocked",
  "ci_blocked",
  "pr_blocked",
];

function detailOf(report: VisitView["report"]): string | null {
  if (!report) {
    return null;
  }

  return ownWordsOf(report.produced ?? {}) ?? report.error ?? null;
}

function ownWordsOf(produced: Record<string, string>): string | undefined {
  return resolvedOf(produced) ?? blockedOf(produced);
}

function resolvedOf(produced: Record<string, string>): string | undefined {
  const resolved: string | undefined = produced.dod_resolved;

  return resolved ? `${DOD_RESOLVED_PREFIX}${resolved}` : undefined;
}

function blockedOf(produced: Record<string, string>): string | undefined {
  return BLOCKED_VALUES.flatMap((name) => produced[name] ?? []).at(0);
}

/** The floor's own word for a dispatch no worker took. */
const UNCLAIMED = /^unclaimed:/;

function classOf(error: string): string {
  return UNCLAIMED.test(error) ? "unclaimed" : classifyError(error).category;
}

const RUNS_READ = 50;

export interface InfraFailuresFloor {
  runsOf: RunsOf<"page">;
  stationRuns: Pick<FloorClient["stationRuns"], "list">;
}

/** How many earlier loop runs on the ticket's branch ended on the cluster rather than on the work, since the window opened: the count a new such failure adds one to. */
export async function floorInfraFailures(
  floor: InfraFailuresFloor,
  { repo, branch, since, excludeRunId }: InfraFailureCountInput,
): Promise<number> {
  const { items: finished } = await (
    await floor.runsOf(repo)
  ).page({ line: LOOP_LINE, open: false }, { limit: RUNS_READ });
  const earlier = finished.filter(
    (run) =>
      run.id !== excludeRunId &&
      new Date(run.createdAt) > since &&
      branchOf(run) === branch,
  );
  const judged = await Promise.all(
    earlier.map((run) => endedOnTheCluster(floor, run)),
  );

  return judged.filter(Boolean).length;
}

async function endedOnTheCluster(
  floor: InfraFailuresFloor,
  run: RunView,
): Promise<boolean> {
  const settled = closedLoopRunOf(
    run,
    await floor.stationRuns.list({ run: run.id }),
  );

  return isInfraFailure(settled.run, settled.visits);
}
