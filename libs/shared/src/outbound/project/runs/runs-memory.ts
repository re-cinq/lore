// In-memory floor runs: the behavioural double for RunsPort.
import type { RunFilter, StartedRun } from "@re-cinq/floor-client";
import { enforceTrue } from "../../../lib/enforce.js";
import type { RunsPort } from "./runs-port.js";

type RunView = StartedRun["run"];

export class InMemoryFloorRuns implements RunsPort {
  private readonly kept = new Map<string, RunView>();

  readonly lines: RunsPort["lines"] = {
    start: async (lineId, starting): Promise<StartedRun> => {
      const run: RunView = {
        id: `run-${this.kept.size + 1}`,
        lineId,
        lineHash: "line-hash",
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
