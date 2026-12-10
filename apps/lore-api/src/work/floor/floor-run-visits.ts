// One node's visits of a floor run, oldest first: what each was briefed with and what it reported.
import type { CostedVisit, FloorClient } from "@re-cinq/floor-client";

export type VisitsFloor = Pick<FloorClient, "runs" | "stationRuns">;

export type RunVisit = {
  id: string;
  nodeId: string;
  iteration: number;
  openedAt: string;
  closedAt: string | null;
  brief: { needs: Record<string, string> };
  report: {
    outcome: string;
    produced: Record<string, string>;
    error: string | null;
  } | null;
};

/** Null for a run the floor does not have. */
export async function runVisits(
  floor: VisitsFloor,
  runId: string,
  query: { node: string; open?: boolean },
): Promise<RunVisit[] | null> {
  const found = await floor.runs.get(runId);

  if (!found) {
    return null;
  }

  const visits = await floor.stationRuns.list({
    run: runId,
    node: query.node,
    ...(query.open === undefined ? {} : { open: query.open }),
  });

  return visits
    .map(toRunVisit)
    .sort((first, second) => first.openedAt.localeCompare(second.openedAt));
}

function toRunVisit(visit: CostedVisit): RunVisit {
  return {
    id: visit.id,
    nodeId: visit.nodeId,
    iteration: visit.iteration,
    openedAt: visit.openedAt,
    closedAt: visit.finishedAt,
    brief: { needs: visit.brief.needs },
    report: visit.report && {
      outcome: visit.report.outcome,
      produced: visit.report.produced ?? {},
      error: visit.report.error ?? null,
    },
  };
}
