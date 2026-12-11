// In-memory floor runs: the behavioural double for RunsPort.
import { createHash } from "node:crypto";
import type {
  CostedVisit,
  CostsRow,
  RunFilter,
  StartedRun,
} from "@re-cinq/floor-client";
import { enforceTrue } from "../../../lib/enforce.js";
import type { RunsPort } from "./runs-port.js";
import { FloorRuns } from "./runs.js";

type RunView = StartedRun["run"];

const NO_EVENTS = "the in-memory floor holds no events";

export class InMemoryFloorRuns implements RunsPort {
  private readonly kept = new Map<string, RunView>();
  private readonly repoVersions = new Map<string, string>();

  /** Gives a repository its own version of a line: a start for that repository runs it, as the floor does, and every other start the floor-wide one. */
  holdRepoVersion(lineId: string, repo: string, hash: string): void {
    this.repoVersions.set(`${lineId}@${repo.toLowerCase()}`, hash);
  }
  private readonly visited = new Map<string, CostedVisit[]>();

  /** Seeds the station visits `stationRuns.list` answers for a run. */
  visit(runId: string, visits: Partial<CostedVisit>[]): void {
    this.visited.set(runId, visits as CostedVisit[]);
  }

  private readonly spending: Array<{ repo: string; at: Date; row: CostsRow }> =
    [];

  /** Seeds a cost row, as the floor groups it, spent by a repository's runs at a moment (now by default). */
  spent(repo: string, row: Partial<CostsRow>, at: Date = new Date()): void {
    this.spending.push({
      repo,
      at,
      row: { visitsMissingCost: 0, unpriced: [], ...row } as CostsRow,
    });
  }

  readonly costs: RunsPort["costs"] = {
    summary: async (filter) =>
      this.spending
        .filter((spent) => spentWithin(spent, filter))
        .map((spent) => spent.row),
  };

  readonly stationRuns: RunsPort["stationRuns"] = {
    list: async ({ run }) => this.visited.get(run) ?? [],
  };

  readonly lines: RunsPort["lines"] = {
    start: async (lineId, starting): Promise<StartedRun> => {
      const run: RunView = {
        id: `run-${this.kept.size + 1}`,
        lineId,
        lineHash:
          this.repoVersions.get(
            `${lineId}@${starting.repo?.toLowerCase() ?? ""}`,
          ) ?? "line-hash",
        repo: starting.repo ?? null,
        subjectKey: null,
        startItems: starting.startItems,
        outcome: null,
        reason: null,
        createdAt: new Date().toISOString(),
        finishedAt: null,
      };

      this.kept.set(run.id, run);

      return { run, joined: false };
    },
    version: async () => null,
  };

  /** Holds no events: running a station again by hand is tested over the recorded floor. */
  readonly events: RunsPort["events"] = {
    post: () => Promise.reject(new Error(NO_EVENTS)),
    get: () => Promise.reject(new Error(NO_EVENTS)),
  };

  /** Keeps every file a run is started with, by the hash the floor would answer. */
  readonly stored = new Map<string, Uint8Array>();

  readonly blobs: RunsPort["blobs"] = {
    put: async (bytes) => {
      const hash = createHash("sha256").update(bytes).digest("hex");

      this.stored.set(hash, bytes);

      return { hash, size: bytes.length };
    },
  };

  readonly runs: RunsPort["runs"] = {
    list: async (filter) => ({
      items: [...this.kept.values()]
        .filter((run) => matches(run, filter))
        .reverse(),
      nextCursor: null,
    }),
    get: async (runId) => {
      const run = this.kept.get(runId);

      return run ? { run, bag: {} } : null;
    },
    cancel: async (runId, reason) => {
      const run = this.kept.get(runId);

      enforceTrue(run, Error, `no run ${runId}`);

      const cancelled: RunView = {
        ...run,
        outcome: "cancelled",
        reason,
        finishedAt: new Date().toISOString(),
      };

      this.kept.set(runId, cancelled);

      return cancelled;
    },
  };
}

const FILTERED_FIELDS: ReadonlyArray<
  [keyof RunFilter, (run: RunView) => unknown]
> = [
  ["repo", (run) => run.repo],
  ["line", (run) => run.lineId],
  ["subject", (run) => run.subjectKey],
  ["open", (run) => run.finishedAt === null],
];

function matches(run: RunView, filter: RunFilter): boolean {
  return FILTERED_FIELDS.every(
    ([field, valueOf]) =>
      filter[field] === undefined || valueOf(run) === filter[field],
  );
}

/** The parts of the floor a test answers itself; the rest is the in-memory floor. */
export interface FloorParts {
  lines?: Partial<RunsPort["lines"]>;
  runs?: Partial<RunsPort["runs"]>;
  stationRuns?: Partial<RunsPort["stationRuns"]>;
}

/** `repo`'s runs over the in-memory floor, with the parts a test answers itself in their place. */
export function inMemoryRunsOf(
  repo: string,
  parts: FloorParts = {},
): FloorRuns {
  const memory = new InMemoryFloorRuns();

  return new FloorRuns(repo, {
    ...memory,
    lines: { ...memory.lines, ...parts.lines },
    runs: { ...memory.runs, ...parts.runs },
    stationRuns: { ...memory.stationRuns, ...parts.stationRuns },
  });
}

/** Whether a seeded cost falls inside the filter: its repository, when one is named, and its window. */
function spentWithin(
  spent: { repo: string; at: Date },
  filter: Partial<Record<"repo" | "since" | "until", string>>,
): boolean {
  const time = spent.at.getTime();

  return (
    (filter.repo ?? spent.repo) === spent.repo &&
    time >= Date.parse(filter.since ?? "1970-01-01T00:00:00Z") &&
    time < Date.parse(filter.until ?? "9999-12-31T00:00:00Z")
  );
}
