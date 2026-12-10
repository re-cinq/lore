import { describe, expect, it } from "vitest";
import { LoreError, refusalOf } from "./lore-error.js";

const LOOP_SWITCH = {
  method: "put",
  path: "/api/repos/{owner}/{repo}/loops/{key}",
} as const;

function refusal(
  status: number,
  body: unknown,
  retryAfter: string | null = null,
) {
  const error = refusalOf(LOOP_SWITCH, { status, body, retryAfter });

  return {
    code: error.code,
    status: error.status,
    reason: error.reason,
    message: error.message,
  };
}

describe("refusalOf", () => {
  it("answers forbidden for a 403 whose error is insufficient_scope, which are not lore-api's words", () => {
    expect(refusal(403, { error: "insufficient_scope" }).code).toBe(
      "forbidden",
    );
  });

  it("answers insufficient_scope for a 403 whose error is insufficient scope, naming the method and route", () => {
    expect(refusal(403, { error: "insufficient scope" })).toEqual({
      code: "insufficient_scope",
      status: 403,
      reason: "insufficient scope",
      message:
        "PUT /api/repos/{owner}/{repo}/loops/{key} answered 403: insufficient scope",
    });
  });

  it("answers forbidden for any other 403, and reads a problem document's title as the reason", () => {
    expect([
      refusal(403, { error: "not a member of the repository" }).code,
      refusal(403, {
        type: "about:blank",
        title: "issue_closed",
        status: 403,
        detail: "closed",
      }),
    ]).toEqual([
      "forbidden",
      {
        code: "forbidden",
        status: 403,
        reason: "issue_closed",
        message:
          "PUT /api/repos/{owner}/{repo}/loops/{key} answered 403: issue_closed",
      },
    ]);
  });

  it.each([
    [400, "bad_request"],
    [401, "unauthorized"],
    [404, "not_found"],
    [409, "conflict"],
    [413, "too_large"],
    [501, "not_implemented"],
    [500, "unavailable"],
    [502, "unavailable"],
    [418, "unavailable"],
  ])("answers %i as %s", (status, code) => {
    expect(refusal(status, { error: "x" }).code).toBe(code);
  });

  it("answers no_floor for a 503 whose reason is no_floor, unavailable for another 503", () => {
    expect([
      refusal(503, { error: "no_floor" }).code,
      refusal(503, {
        type: "about:blank",
        title: "no_floor",
        status: 503,
        detail: "",
      }).code,
      refusal(503, { error: "github_unavailable" }).code,
    ]).toEqual(["no_floor", "no_floor", "unavailable"]);
  });

  it("answers rate_limited with the seconds of Retry-After, and none when the header is absent, empty or not a number", () => {
    const seconds = (retryAfter: string | null) =>
      refusalOf(LOOP_SWITCH, {
        status: 429,
        body: { error: "rate limited" },
        retryAfter,
      }).retryAfterSeconds;

    expect([
      seconds("60"),
      seconds(null),
      seconds("soon"),
      seconds(""),
    ]).toEqual([60, undefined, undefined, undefined]);
  });

  it("answers the status alone when the body names no reason", () => {
    expect(refusal(404, "Not Found")).toEqual({
      code: "not_found",
      status: 404,
      reason: undefined,
      message: "PUT /api/repos/{owner}/{repo}/loops/{key} answered 404",
    });
  });
});

describe("LoreError", () => {
  it("is an Error named LoreError carrying its code", () => {
    const error = new LoreError({
      code: "unreachable",
      message: "GET /api/floor-runs: no answer",
    });

    expect([
      error instanceof Error,
      error.name,
      error.code,
      error.status,
    ]).toEqual([true, "LoreError", "unreachable", undefined]);
  });
});
