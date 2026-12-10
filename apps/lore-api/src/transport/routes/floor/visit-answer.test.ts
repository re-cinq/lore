import Hapi from "@hapi/hapi";
import { describe, expect, it, vi } from "vitest";
import type {
  VisitAnswer,
  VisitAnswerRefusal,
  VisitAnswered,
} from "../../../work/floor/floor-visit-answer.js";
import { visitAnswerRoute, type VisitAnswerOf } from "./visit-answer.js";

const BODY: VisitAnswer = {
  name: "station_run.reported",
  payload: { report: { outcome: "approved" }, reportedBy: "octocat" },
  dedupeKey: "answer-1",
};

const ANSWERED: VisitAnswered = {
  deadAt: null,
  droppedAt: null,
  lastError: null,
};

function serve(answerOf: VisitAnswerOf) {
  const server = Hapi.server();

  server.auth.scheme("stub", () => ({
    authenticate: (_r, h) => h.authenticated({ credentials: {} }),
  }));
  server.auth.strategy("bearer-scope", "stub");
  server.auth.default("bearer-scope");
  server.route(visitAnswerRoute(answerOf));

  return server;
}

const post = (answerOf: VisitAnswerOf, payload: unknown) =>
  serve(answerOf).inject({
    method: "POST",
    url: "/api/assembly-runs/run-1/visits/v-2/answer",
    payload: payload as object,
  });

const REFUSAL_STATUSES: [VisitAnswerRefusal, number][] = [
  ["run_not_found", 404],
  ["visit_not_found", 404],
  ["visit_closed", 409],
  ["line_not_allowed", 403],
  ["event_not_allowed", 403],
];

const BAD_BODIES: [string, unknown][] = [
  ["without dedupeKey", { name: BODY.name, payload: BODY.payload }],
  ["with an empty outcome", { ...BODY, payload: { report: { outcome: "" } } }],
  ["without report", { ...BODY, payload: {} }],
];

describe("POST /api/assembly-runs/{id}/visits/{visitId}/answer", () => {
  it("answers 200 with deadAt, droppedAt and lastError having asked the reader for run-1, v-2 and the body", async () => {
    const asked: unknown[] = [];

    const res = await post(async (...args) => {
      asked.push(args);

      return ANSWERED;
    }, BODY);

    expect({ status: res.statusCode, body: res.result, asked }).toEqual({
      status: 200,
      body: ANSWERED,
      asked: [["run-1", "v-2", BODY]],
    });
  });

  it.each(REFUSAL_STATUSES)(
    "answers %s with status %i",
    async (refusal, status) => {
      const res = await post(async () => refusal, BODY);

      expect(res.statusCode).toBe(status);
    },
  );

  it.each(BAD_BODIES)(
    "answers 400 for a body %s and asks the reader nothing",
    async (_label, body) => {
      const asked: unknown[] = [];

      const res = await post(async (...args) => {
        asked.push(args);

        return ANSWERED;
      }, body);

      expect({ status: res.statusCode, asked }).toEqual({
        status: 400,
        asked: [],
      });
    },
  );

  it("logs one line `refused 409 visit_closed` naming the route and not the dedupeKey", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await post(async () => "visit_closed", BODY);

    expect(warn.mock.calls).toEqual([
      [
        "[station-service] refused 409 visit_closed for POST /api/assembly-runs/{id}/visits/{visitId}/answer",
      ],
    ]);
    warn.mockRestore();
  });
});
