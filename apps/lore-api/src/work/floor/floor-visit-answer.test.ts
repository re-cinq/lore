import { describe, expect, it } from "vitest";
import type { FloorClient, FloorEventView } from "@re-cinq/floor-client";
import { POSTED } from "@re-cinq/lore-shared/floor/floor-run.fixtures.js";
import { FLOOR_RUN, FLOOR_VISIT } from "./floor-run.fixtures.js";
import {
  answerVisit,
  type VisitAnswer,
  type VisitAnswerRefusal,
} from "./floor-visit-answer.js";

type Floor = Pick<FloorClient, "runs" | "stationRuns" | "events">;
type Posted = Parameters<FloorClient["events"]["post"]>[0];

const OPEN_VISIT = { ...FLOOR_VISIT, id: "v-2", runId: "run-1" };
const CLOSED_VISIT = {
  ...FLOOR_VISIT,
  id: "v-1",
  runId: "run-1",
  finishedAt: "2026-09-30T10:05:00.000Z",
};
const OTHER_RUN_VISIT = { ...FLOOR_VISIT, id: "v-7", runId: "run-2" };
const SHIPPED = new Set(["code-review"]);

const ANSWER: VisitAnswer = {
  name: "station_run.reported",
  payload: { report: { outcome: "approved" } },
  dedupeKey: "answer-1",
};

function floorWith(
  event: FloorEventView = POSTED,
  runs: Record<string, typeof FLOOR_RUN> = {
    "run-1": { ...FLOOR_RUN, lineId: "my-line" },
  },
) {
  const visits = [OPEN_VISIT, CLOSED_VISIT, OTHER_RUN_VISIT];
  const posted: Posted[] = [];
  const floor = {
    runs: {
      get: async (id: string) => (runs[id] ? { run: runs[id], bag: {} } : null),
    },
    stationRuns: {
      get: async (id: string) =>
        visits.find((visit) => visit.id === id) ?? null,
    },
    events: {
      post: async (event_: Posted) => {
        posted.push(event_);

        return event;
      },
    },
  } as unknown as Floor;

  return { deps: { floor, shippedLines: () => SHIPPED }, posted };
}

interface RefusedAnswer {
  label: string;
  runId: string;
  visitId: string;
  answer: VisitAnswer;
  refusal: VisitAnswerRefusal;
}

const REFUSED_ANSWERS: RefusedAnswer[] = [
  {
    label: "the event name line.start",
    runId: "run-1",
    visitId: "v-2",
    answer: { ...ANSWER, name: "line.start" },
    refusal: "event_not_allowed",
  },
  {
    label: "a run of the shipped line code-review",
    runId: "run-s",
    visitId: "v-2",
    answer: ANSWER,
    refusal: "line_not_allowed",
  },
  {
    label: "run-9 the floor does not hold",
    runId: "run-9",
    visitId: "v-2",
    answer: ANSWER,
    refusal: "run_not_found",
  },
  {
    label: "visit v-7 that belongs to run-2",
    runId: "run-1",
    visitId: "v-7",
    answer: ANSWER,
    refusal: "visit_not_found",
  },
  {
    label: "a visit the floor does not hold",
    runId: "run-1",
    visitId: "v-404",
    answer: ANSWER,
    refusal: "visit_not_found",
  },
  {
    label: "the closed visit v-1",
    runId: "run-1",
    visitId: "v-1",
    answer: ANSWER,
    refusal: "visit_closed",
  },
];

describe("answerVisit", () => {
  it("posts visit v-2 of run-1's answer approved as station_run.reported by lore, its dedupe key answer-1 scoped to the visit, and returns the event's deadAt, droppedAt and lastError", async () => {
    const { deps, posted } = floorWith();

    const result = await answerVisit(deps, "run-1", "v-2", ANSWER);

    expect({ result, posted }).toEqual({
      result: { deadAt: null, droppedAt: null, lastError: null },
      posted: [
        {
          name: "station_run.reported",
          payload: {
            visitId: "v-2",
            worker: "lore",
            report: { outcome: "approved" },
          },
          dedupeKey: "visit-answer:v-2:answer-1",
          runId: "run-1",
        },
      ],
    });
  });

  it("carries reportedBy octocat into the event when given and leaves it out when absent", async () => {
    const withName = floorWith();
    const without = floorWith();

    await answerVisit(withName.deps, "run-1", "v-2", {
      ...ANSWER,
      payload: { ...ANSWER.payload, reportedBy: "octocat" },
    });
    await answerVisit(without.deps, "run-1", "v-2", ANSWER);

    expect({
      withName: withName.posted.map((event) => event.payload),
      without: without.posted.map((event) => event.payload),
    }).toEqual({
      withName: [
        {
          visitId: "v-2",
          worker: "lore",
          report: { outcome: "approved" },
          reportedBy: "octocat",
        },
      ],
      without: [
        { visitId: "v-2", worker: "lore", report: { outcome: "approved" } },
      ],
    });
  });

  it("returns the floor's deadAt and lastError when the floor answers a dead event", async () => {
    const { deps } = floorWith({
      ...POSTED,
      deadAt: "2026-10-06T10:05:00.000Z",
      lastError: "no such visit",
    });

    const result = await answerVisit(deps, "run-1", "v-2", ANSWER);

    expect(result).toEqual({
      deadAt: "2026-10-06T10:05:00.000Z",
      droppedAt: null,
      lastError: "no such visit",
    });
  });

  it.each(REFUSED_ANSWERS)(
    "refuses $label with the matching refusal and posts nothing",
    async ({ runId, visitId, answer, refusal }) => {
      const { deps, posted } = floorWith(POSTED, {
        "run-1": { ...FLOOR_RUN, lineId: "my-line" },
        "run-s": { ...FLOOR_RUN, id: "run-s", lineId: "code-review" },
      });

      const result = await answerVisit(deps, runId, visitId, answer);

      expect({ result, posted }).toEqual({ result: refusal, posted: [] });
    },
  );
});
