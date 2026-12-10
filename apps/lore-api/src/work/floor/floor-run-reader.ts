// A run that lives on the external floor, read through its client and answered in the models the run page already reads. Nothing here writes: a floor run is changed only by the floor.
import type {
  FloorClient,
  RunView,
  VisitView,
  RunFilter,
} from "@re-cinq/floor-client";
import type {
  AssemblyRunQuery,
  AssemblyRunStatus,
  AssemblyRunRecord,
  AssemblyRunSummary,
  StationRunRecord,
} from "@re-cinq/lore-shared/project/assembly-runs/assembly-runs-port.js";
import type { AgentRunTurnRow } from "@re-cinq/lore-shared/project/agent-run-turns/agent-run-turns-port.js";
import type { RunGraph } from "@re-cinq/lore-shared/project/assembly-runs/run-graph.js";
import { startValueOf } from "@re-cinq/lore-shared/floor/run-start-items.js";
import type { PipelineNode } from "@re-cinq/lore-shared/loops/loop-sections.js";
import { miniPipeline } from "@re-cinq/lore-shared/loops/mini-pipeline.js";
import {
  floorRunFilters,
  floorPageFilter,
  matchesFloorQuery,
  pagesToRead,
  searchEnded,
} from "./floor-run-query.js";
import {
  floorRunToAssemblyRun,
  floorRunToSummary,
  visitToStationRun,
} from "./floor-run-mapping.js";
import { readLineFacts, type LineFacts } from "./floor-line-facts.js";
import { costsByRunOf, costUsdOf } from "./floor-costs.js";
import { newestRunPerTask, type TaskRunsAsk } from "./floor-task-runs.js";
import { recordsOf, runNodeLogs, runTurns } from "./floor-run-records.js";
import {
  visitEvents,
  visitModelCalls,
  type VisitReadDeps,
} from "./floor-visit-reads.js";
import { type FloorNodeLogs } from "./floor-records.js";
import { memoizeByKeyWithTtl } from "../chunks/ttl-memo.js";
import type { UpgradeRunFloor } from "./upgrade-run.js";
import { keepingSettledVisits } from "./settled-run-visits.js";

export type FloorRunSource = Pick<
  FloorClient,
  "runs" | "stationRuns" | "lines" | "stations" | "costs" | "events" | "blobs"
>;

const EVENTS_PER_READ = 200;
const DEFAULT_LIST_LIMIT = 50;

/** How many pages a search for a task's run reads before giving up: 500 runs of one line. */
const TASK_SEARCH_PAGES = 10;

const DEFAULT_PAGE_LIMIT = 25;

const RUN_READ_TTL_MS = 3_000;

export interface FloorRunListing {
  run: AssemblyRunSummary;
  pipeline: PipelineNode[];
  startItems: RunView["startItems"];
}

export interface FloorRunPage {
  runs: FloorRunListing[];
  nextCursor: string | null;
}

/** A task's run as the backlog page draws its ticket: the run, the line's graph and the visits as node rows. */
export interface TaskRunContext {
  run: AssemblyRunSummary;
  graph: RunGraph;
  visits: Array<{ nodeId: string; iteration: number; outcome: string | null }>;
}

export interface FloorRunPageQuery {
  repo?: string;
  /** One line's runs only, by the line's name. */
  line?: string;
  /** The runs keyed on one subject, such as `pr_url:<url>` for a pull request's reviews. */
  subject?: string;
  status?: AssemblyRunStatus;
  /** Only the runs that are queued or running. */
  open?: boolean;
  cursor?: string;
  limit?: number;
}

export class FloorRunReader {
  /** A line version is its content, so what it says about its nodes never changes once read. */
  private readonly lines = new Map<string, Promise<LineFacts>>();

  /** A page asks for the same run several times in one burst (the run, its nodes, its upgrade); they share one floor read. */
  private readonly runById = memoizeByKeyWithTtl(
    (runId: string) => this.floor.runs.get(runId),
    RUN_READ_TTL_MS,
  );

  /** A run's visits: asked of the floor once for a finished run, every time for an open one. */
  private readonly visitsOf = keepingSettledVisits((runId) =>
    this.floor.stationRuns.list({ run: runId }),
  );

  constructor(private readonly floor: FloorRunSource) {}

  /** The floor as an upgrade reads it: this reader's shared run read, the client's own everything else. */
  upgradeFloor(): UpgradeRunFloor {
    return {
      runs: { ...this.floor.runs, get: this.runById },
      lines: this.floor.lines,
    };
  }

  async getById(runId: string): Promise<AssemblyRunRecord | null> {
    const found = await this.runById(runId);

    return found ? this.recordOf(found.run) : null;
  }

  /** The floor's runs the query matches, newest first within each of the lists it took to ask. */
  async listSummaries(query: AssemblyRunQuery): Promise<AssemblyRunSummary[]> {
    return (await this.matchingRuns(query)).map(({ summary }) => summary);
  }

  /** Each task's newest run on one line of the repository, with its graph and visits, in ONE walk of the line's list: newest first, page by page until every task is found or the list ends. A page of tickets once searched the list once per ticket, up to 160 requests a load, which the floor answered with refused connections under a few loads at once; `runs.get` is never asked (re-cinq/floor#52). */
  async taskRunContexts(
    ask: TaskRunsAsk,
  ): Promise<Map<string, TaskRunContext>> {
    const runs = await newestRunPerTask(this.floor, ask);
    const contexts = await Promise.all(
      [...runs].map(
        async ([taskId, run]) => [taskId, await this.contextOf(run)] as const,
      ),
    );

    return new Map(contexts);
  }

  private async contextOf(run: RunView): Promise<TaskRunContext> {
    const [graph, visits] = await Promise.all([
      this.graphOf(run),
      this.visitsOf(run),
    ]);

    return {
      run: floorRunToSummary({ run, visits }),
      graph,
      visits: visits.map(visitOutcome),
    };
  }

  private async matchingRuns(
    query: AssemblyRunQuery,
  ): Promise<Array<{ run: RunView; summary: AssemblyRunSummary }>> {
    const lists = await Promise.all(
      floorRunFilters(query).map((filter) => this.runsFor(filter, query)),
    );
    const runs = lists.flat();
    const summaries = await Promise.all(runs.map((run) => this.summaryOf(run)));

    return runs
      .map((run, at) => ({ run, summary: summaries[at] }))
      .filter(({ summary }) => matchesFloorQuery(summary, query));
  }

  /** One list of the floor's, or a search through it when the list is not keyed on the task asked for. */
  private async runsFor(
    filter: RunFilter,
    query: AssemblyRunQuery,
  ): Promise<RunView[]> {
    if (query.taskId !== undefined && filter.subject === undefined) {
      return this.runOfTask(filter, query.taskId);
    }
    const limit = query.limit ?? DEFAULT_LIST_LIMIT;

    return (await this.floor.runs.list(filter, { limit })).items;
  }

  /** The task's run in a line keyed on something else (the loop keys on the repository's backlog), paged for rather than read off the first page: a repository's finished loop runs keep growing, and the task's run falls off the newest fifty. A task has one run there, so the search stops at it. */
  private async runOfTask(
    filter: RunFilter,
    taskId: string,
  ): Promise<RunView[]> {
    let cursor: string | undefined;

    for (let page = 0; page < TASK_SEARCH_PAGES; page++) {
      const listed = await this.floor.runs.list(filter, {
        limit: DEFAULT_LIST_LIMIT,
        ...(cursor ? { cursor } : {}),
      });
      const started = listed.items.filter(
        (run) => startValueOf(run, "task_id") === taskId,
      );

      if (started.length > 0 || !listed.nextCursor) {
        return started;
      }
      cursor = listed.nextCursor;
    }

    return [];
  }

  /** One page of the floor's runs, newest first (of one repository when asked), each with its mini pipeline; the cursor is the floor's own, handed back untouched. A status is searched for through the floor's pages. */
  async page(query: FloorRunPageQuery): Promise<FloorRunPage> {
    const { status } = query;
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const runs: FloorRunListing[] = [];
    let cursor = query.cursor;
    let nextCursor: string | null = null;

    for (let read = 0; read < pagesToRead(status); read++) {
      const listed = await this.floorPage(query, limit, cursor);

      runs.push(...listed.runs.filter((run) => hasStatus(run, status)));
      nextCursor = listed.nextCursor;
      cursor = nextCursor ?? undefined;

      if (searchEnded(runs.length, limit, nextCursor)) {
        break;
      }
    }

    return { runs, nextCursor };
  }

  private async floorPage(
    query: FloorRunPageQuery,
    limit: number,
    cursor: string | undefined,
  ): Promise<FloorRunPage> {
    const listed = await this.floor.runs.list(floorPageFilter(query), {
      limit,
      ...(cursor ? { cursor } : {}),
    });
    const runs = await Promise.all(
      listed.items.map((run) => this.listingOf(run)),
    );

    return { runs, nextCursor: listed.nextCursor };
  }

  /** One run as the list shows it; null for a run the floor does not hold. */
  async listing(runId: string): Promise<FloorRunListing | null> {
    const found = await this.runById(runId);

    return found ? this.listingOf(found.run) : null;
  }

  async listStationRuns(runId: string): Promise<StationRunRecord[]> {
    const found = await this.runById(runId);

    if (!found) {
      return [];
    }
    const visits = await this.floor.stationRuns.list({ run: runId });
    const [run, facts] = await Promise.all([
      this.recordOf(found.run, visits),
      this.lineFactsOf(found.run),
    ]);

    return visits.map((visit) =>
      visitToStationRun(visit, { ...run, routes: facts.routes }),
    );
  }

  visitModelCalls(runId: string, visitId: string) {
    return visitModelCalls(this.visitReadDeps(), runId, visitId);
  }

  visitEvents(runId: string, visitId: string) {
    return visitEvents(this.visitReadDeps(), runId, visitId);
  }

  private visitReadDeps(): VisitReadDeps {
    const { stationRuns, events } = this.floor;

    return {
      visitById: (visitId) => stationRuns.get(visitId),
      runById: async (runId) => (await this.runById(runId))?.run ?? null,
      eventsPage: (runId, since) =>
        events.feed({ run: runId, since }, { limit: EVENTS_PER_READ }),
      recordsOf: (visit, kind) =>
        recordsOf(this.floor.stationRuns, visit, kind),
      lineFactsOf: (run) => this.lineFactsOf(run),
    };
  }

  /** Every turn of the run, visit by visit in the order the walk opened them. */
  turns(runId: string): Promise<AgentRunTurnRow[]> {
    return runTurns(this.floor.stationRuns, runId);
  }

  /** The log the floor kept for one of the run's visits, named as the run page names it (`floor-<visit id>`); null for a name of no visit of this run. */
  nodeLogs(
    runId: string,
    agentCrName: string,
    tail: number | undefined,
  ): Promise<FloorNodeLogs | null> {
    return runNodeLogs(this.floor.stationRuns, runId, agentCrName, tail);
  }

  async costUsd(runId: string): Promise<number | null> {
    return costUsdOf(this.floor.costs, runId);
  }

  /** The cost of each run: one read per run for a short list, one for a long page; a failed read leaves its runs without a cost. */
  costsByRun(
    runs: readonly { id: string; createdAt: Date }[],
  ): Promise<Map<string, number>> {
    return costsByRunOf(this.floor.costs, runs);
  }

  /** The run as a record; `known` is its visits when the caller already read them, so they are not read twice. */
  async recordOf(
    run: RunView,
    known?: VisitView[],
  ): Promise<AssemblyRunRecord> {
    const [visits, graph] = await Promise.all([
      known ?? this.visitsOf(run),
      this.graphOf(run),
    ]);

    return floorRunToAssemblyRun({ run, visits, graph });
  }

  private async listingOf(run: RunView): Promise<FloorRunListing> {
    const [visits, graph] = await Promise.all([
      this.visitsOf(run),
      this.graphOf(run),
    ]);

    return {
      run: floorRunToSummary({ run, visits }),
      pipeline: miniPipeline(graph.nodes, visits.map(visitOutcome)),
      startItems: run.startItems,
    };
  }

  /** A finished run's status reads from its verdict; only an open one needs its visits to tell queued from running. */
  private async summaryOf(run: RunView): Promise<AssemblyRunSummary> {
    const visits = run.finishedAt
      ? []
      : await this.floor.stationRuns.list({ run: run.id });

    return floorRunToSummary({ run, visits });
  }

  private async graphOf(run: RunView): Promise<RunGraph> {
    return (await this.lineFactsOf(run)).graph;
  }

  private lineFactsOf(run: RunView): Promise<LineFacts> {
    const known = this.lines.get(run.lineHash);

    if (known) {
      return known;
    }
    const reading = readLineFacts(this.floor, run);

    this.lines.set(run.lineHash, reading);

    return reading;
  }
}

function hasStatus(
  listing: FloorRunListing,
  status: AssemblyRunStatus | undefined,
): boolean {
  return status === undefined || listing.run.status === status;
}

function visitOutcome(visit: VisitView): TaskRunContext["visits"][number] {
  return {
    nodeId: visit.nodeId,
    iteration: visit.iteration,
    outcome: visit.report?.outcome ?? null,
  };
}
