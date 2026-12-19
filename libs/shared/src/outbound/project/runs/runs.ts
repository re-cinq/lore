// A repository's runs on the floor.
import type {
  CostsFilter,
  CostsGroupBy,
  CostsRow,
  Item,
  RunFilter,
  RunPage,
  RunView,
  StartedRun,
  StartRun,
  VisitView,
} from "@re-cinq/floor-client";
import { enforceTrue } from "../../../lib/enforce.js";
import { floorRepoOf } from "../../floor/floor-items.js";
import { startLine } from "../../floor/floor-line-start.js";
import {
  everyFloorRun,
  findFloorRun,
  walkFloorRuns,
  type RunPagesAsk,
  type RunWalk,
} from "../../floor/floor-run-pages.js";
import {
  runNodeByHand,
  RunNodeRefusal,
  type FloorPatience,
  type NodeRunAsked,
  type RunNodeAsk,
} from "../../floor/run-node-by-hand.js";
import type { RunsPort } from "./runs-port.js";

/** What a repository's runs are filtered by: the floor's own filter, with the repository fixed. */
export type RepoRunFilter = Partial<
  Pick<RunFilter, "line" | "subject" | "open" | "since">
>;

/** What the costs of a repository's runs are filtered by: the floor's own costs filter, with the repository fixed. */
export type RepoCostsFilter = Partial<
  Pick<
    Extract<CostsFilter, { since: string }>,
    "since" | "until" | "line" | "station"
  >
>;

export interface PageAt {
  cursor?: string;
  limit?: number;
}

/** How a step that works on several repositories reaches each one's runs, by the methods it uses. */
export type RunsOf<Method extends keyof FloorRuns = "start"> = (
  repo: string,
) => Promise<Pick<FloorRuns, Method>>;

export class FloorRuns {
  constructor(
    private readonly fullName: string,
    private readonly floor: RunsPort,
  ) {}

  start(lineId: string, starting: Omit<StartRun, "repo">): Promise<StartedRun> {
    return startLine(this.floor.lines, lineId, {
      ...starting,
      repo: floorRepoOf(this.fullName),
    });
  }

  /** What the repository's runs cost on the floor, grouped as asked; never another repository's, whatever the filter handed in names. */
  costs(filter: RepoCostsFilter, group: CostsGroupBy): Promise<CostsRow[]> {
    return this.floor.costs.summary(
      { ...filter, repo: floorRepoOf(this.fullName) },
      group,
    );
  }

  /** What a run cost, for a run id read from this repository's own run list; null when the floor has no cost row for it. */
  async runCost(runId: string): Promise<CostsRow | null> {
    const rows = await this.floor.costs.summary({ run: runId }, "run");

    return rows.find((row) => row.key === runId) ?? null;
  }

  /** One page of the repository's runs matching the filter, newest first. */
  page(filter: RepoRunFilter = {}, at: PageAt = {}): Promise<RunPage> {
    return this.floor.runs.list(this.scoped(filter), at);
  }

  /** Every one of the repository's runs matching the filter, over all pages, newest first; throws FloorRunsTruncated when the floor's list was not read to its end. */
  every(filter: RepoRunFilter = {}, ask: RunPagesAsk = {}): Promise<RunView[]> {
    return everyFloorRun(this.floor.runs, this.scoped(filter), ask);
  }

  /** Hands each page of the repository's runs matching the filter to `take`, newest first, until it answers true; `truncated` when the walk stopped before the list's end. */
  walk(
    filter: RepoRunFilter,
    take: (page: RunView[]) => boolean,
  ): Promise<RunWalk> {
    return walkFloorRuns(this.floor.runs, this.scoped(filter), take);
  }

  /** The repository's first run matching both the filter and `wanted`, newest first; null when none does. */
  find(
    filter: RepoRunFilter,
    wanted: (run: RunView) => boolean,
  ): Promise<RunView | null> {
    return findFloorRun(this.floor.runs, this.scoped(filter), wanted);
  }

  /** Null for a run of another repository, as for a run the floor does not have: one repository's view never reads another's. */
  async get(
    runId: string,
  ): Promise<{ run: RunView; bag: Record<string, Item> } | null> {
    const found = await this.floor.runs.get(runId);

    return found?.run.repo === floorRepoOf(this.fullName) ? found : null;
  }

  async cancel(runId: string, reason: string): Promise<RunView> {
    enforceTrue(
      await this.get(runId),
      Error,
      `${this.fullName} has no run ${runId} to cancel`,
    );

    return this.floor.runs.cancel(runId, reason);
  }

  /** The run's station visits; none for a run of another repository, as for a run the floor does not have. */
  async visits(runId: string): Promise<VisitView[]> {
    return (await this.get(runId))
      ? this.floor.stationRuns.list({ run: runId })
      : [];
  }

  /** Runs one node of the repository's run again by hand; a run of another repository is refused 404, before anything is posted. */
  async retryStation(
    ask: RunNodeAsk,
    patience?: FloorPatience,
  ): Promise<NodeRunAsked> {
    enforceTrue(
      await this.get(ask.runId),
      (message) => new RunNodeRefusal(message, 404),
      `${this.fullName} has no run ${ask.runId}`,
    );

    return runNodeByHand(this.floor, ask, patience);
  }

  /** The repository leads the filter, as the floor's query reads it, and stays this one's whatever the filter handed in carries. */
  private scoped(filter: RepoRunFilter): RunFilter {
    const repo = floorRepoOf(this.fullName);

    return Object.assign({ repo, ...filter }, { repo });
  }
}
