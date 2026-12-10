import type { FloorClient, Report } from "@re-cinq/floor-client";

export const STATION_RUN_REPORTED = "station_run.reported";

export type VisitAnswer = {
  name: string;
  payload: { report: Report; reportedBy?: string };
  dedupeKey: string;
};

export type VisitAnswerRefusal =
  | "run_not_found"
  | "visit_not_found"
  | "visit_closed"
  | "line_not_allowed"
  | "event_not_allowed";

export type VisitAnswered = {
  deadAt: string | null;
  droppedAt: string | null;
  lastError: string | null;
};

type VisitAnswerDeps = {
  floor: Pick<FloorClient, "runs" | "stationRuns" | "events">;
  shippedLines: () => ReadonlySet<string> | Promise<ReadonlySet<string>>;
};

export async function answerVisit(
  deps: VisitAnswerDeps,
  runId: string,
  visitId: string,
  answer: VisitAnswer,
): Promise<VisitAnswered | VisitAnswerRefusal> {
  const refusal = await refusalOf(deps, runId, visitId, answer);

  return refusal ?? postAnswer(deps.floor.events, runId, visitId, answer);
}

async function refusalOf(
  deps: VisitAnswerDeps,
  runId: string,
  visitId: string,
  answer: VisitAnswer,
): Promise<VisitAnswerRefusal | null> {
  if (answer.name !== STATION_RUN_REPORTED) {
    return "event_not_allowed";
  }
  const { runs, stationRuns } = deps.floor;
  const found = await runs.get(runId);

  if (!found) {
    return "run_not_found";
  }

  if ((await deps.shippedLines()).has(found.run.lineId)) {
    return "line_not_allowed";
  }

  return visitRefusal(await stationRuns.get(visitId), runId);
}

function visitRefusal(
  visit: Awaited<ReturnType<FloorClient["stationRuns"]["get"]>>,
  runId: string,
): VisitAnswerRefusal | null {
  if (!visit || visit.runId !== runId) {
    return "visit_not_found";
  }

  return visit.finishedAt === null ? null : "visit_closed";
}

async function postAnswer(
  events: VisitAnswerDeps["floor"]["events"],
  runId: string,
  visitId: string,
  answer: VisitAnswer,
): Promise<VisitAnswered> {
  const { report, reportedBy } = answer.payload;
  const { deadAt, droppedAt, lastError } = await events.post({
    name: STATION_RUN_REPORTED,
    payload: {
      visitId,
      worker: "lore",
      report,
      ...(reportedBy ? { reportedBy } : {}),
    },
    dedupeKey: `visit-answer:${visitId}:${answer.dedupeKey}`,
    runId,
  });

  return { deadAt, droppedAt, lastError };
}
