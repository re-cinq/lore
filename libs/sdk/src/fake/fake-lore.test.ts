import { describe, expect, it } from "vitest";
import { CONTRACT } from "../generated/contract.js";
import { describe as describeRoute } from "../lore-error.js";
import { SDK_ROUTES } from "../routes.js";
import { createFakeLore, FAKE_ROUTES, type Scope } from "./fake-lore.js";
import { ACME } from "./seed.fixtures.js";

const TOKEN = "lore_fake_token";
const BEARER = `Bearer ${TOKEN}`;
const ISSUES = "/api/repos/acme/payments/issues";
const fake = (scopes?: Scope[]) =>
  createFakeLore(ACME, { token: TOKEN, scopes });

describe("the fake Lore's routes", () => {
  it("serves every route the SDK calls, and no other", () => {
    expect(FAKE_ROUTES.map(describeRoute).sort()).toEqual(
      SDK_ROUTES.map(describeRoute).sort(),
    );
  });

  it("answers 501 naming GET /api/tokens, a route it does not serve, before it reads the token", () => {
    expect(fake().answer({ method: "get", url: "/api/tokens" })).toEqual({
      status: 501,
      body: { error: "the fake Lore does not serve GET /api/tokens" },
    });
  });

  it("answers 501 naming the memory action list and the trace kind graph", () => {
    const lore = fake();

    expect([
      lore.answer({
        method: "POST",
        url: "/api/memory",
        authorization: BEARER,
        body: { action: "list" },
      }),
      lore.answer({
        method: "GET",
        url: "/api/repos/acme/payments/trace/graph",
        authorization: BEARER,
      }),
    ]).toEqual([
      {
        status: 501,
        body: { error: "the fake Lore does not serve the memory action list" },
      },
      {
        status: 501,
        body: { error: "the fake Lore does not serve the trace kind graph" },
      },
    ]);
  });

  it("answers 404 for acme/billing, a repository the seed does not hold, on a repository route, the context and the tasks", () => {
    const lore = fake();
    const missing = {
      status: 404,
      body: { error: "repository acme/billing is not in the seed" },
    };

    expect([
      lore.answer({
        method: "GET",
        url: "/api/repos/acme/billing/issues",
        authorization: BEARER,
      }),
      lore.answer({
        method: "POST",
        url: "/api/context",
        authorization: BEARER,
        body: { repo: "acme/billing", query: "retries?" },
      }),
      lore.answer({
        method: "GET",
        url: "/api/repo-tasks?repo=acme%2Fbilling",
        authorization: BEARER,
      }),
    ]).toEqual([missing, missing, missing]);
  });

  it("answers 404 for a spec path the seed does not hold", () => {
    expect(
      fake().answer({
        method: "GET",
        url: "/api/repos/acme/payments/trace/document?path=specs/none.md",
        authorization: BEARER,
      }),
    ).toEqual({ status: 404, body: { error: "not found" } });
  });
});

describe("the fake Lore's token and scope check", () => {
  it.each([
    ["no token", undefined, 401, "unauthorized"],
    ["another start's token", "Bearer lore_fake_old", 401, "invalid token"],
  ])(
    "refuses %s with %i and lore-api's word",
    (_case, authorization, status, error) => {
      expect(
        fake().answer({ method: "GET", url: ISSUES, authorization }),
      ).toEqual({ status, body: { error } });
    },
  );

  it("lets a read token list issues and refuses it an issue create with 403 insufficient scope, filing nothing", () => {
    const lore = fake(["read"]);
    const refused = lore.answer({
      method: "POST",
      url: ISSUES,
      authorization: BEARER,
      body: { title: "Not filed", body: "" },
    });
    const listed = lore.answer({
      method: "GET",
      url: ISSUES,
      authorization: BEARER,
    });

    expect({ refused, listed }).toMatchObject({
      refused: { status: 403, body: { error: "insufficient scope" } },
      listed: { status: 200, body: { issues: [{ number: 412 }] } },
    });
  });

  it("refuses the default read and write token a loop switch, which asks for admin, and lets an admin token write", () => {
    const loop = {
      method: "PUT",
      url: "/api/repos/acme/payments/loops/merge",
      authorization: BEARER,
      body: { enabled: true },
    };

    expect([fake().answer(loop), fake(["admin"]).answer(loop)]).toEqual([
      { status: 403, body: { error: "insufficient scope" } },
      { status: 200, body: { ok: true, key: "merge", enabled: true } },
    ]);
  });

  it("asks each route for the scope lore-api's contract names: read for the issue list, write for an issue create, admin for a loop switch, none for a line start", () => {
    expect([
      CONTRACT.scopes["GET /api/repos/{owner}/{repo}/issues"],
      CONTRACT.scopes["POST /api/repos/{owner}/{repo}/issues"],
      CONTRACT.scopes["PUT /api/repos/{owner}/{repo}/loops/{key}"],
      CONTRACT.scopes["POST /api/floor/assembly-lines/{lineId}/start"],
    ]).toEqual(["read", "write", "admin", null]);
  });

  it("starts a line for a read token, since the route names no scope", () => {
    const started = fake(["read"]).answer({
      method: "POST",
      url: "/api/floor/assembly-lines/triage/start",
      authorization: BEARER,
      body: { repo: "github.com/acme/payments", startItems: {} },
    });

    expect(started.status).toBe(200);
  });
});

describe("the fake Lore's request checks", () => {
  it.each([
    [
      "an issue with no title",
      { method: "POST", url: ISSUES, body: { body: "x" } },
      "invalid request body at title: Invalid input: expected string, received undefined",
    ],
    [
      "an issue create with no body at all",
      { method: "POST", url: ISSUES },
      "invalid request body at the root: Invalid input: expected object, received undefined",
    ],
    [
      "an issue list whose state is merged",
      { method: "GET", url: `${ISSUES}?state=merged` },
      "state must be one of open, closed, all",
    ],
    [
      "an issue list whose detail is yes",
      { method: "GET", url: `${ISSUES}?detail=yes` },
      "detail must be true",
    ],
    [
      "an issue read whose detail is yes",
      { method: "GET", url: `${ISSUES}/412?detail=yes` },
      "detail must be true",
    ],
    [
      "a ticket search with no query",
      { method: "GET", url: "/api/repos/acme/payments/tickets/search" },
      "query is required",
    ],
    [
      "a task list with no repo",
      { method: "GET", url: "/api/repo-tasks" },
      "repo is required",
    ],
    [
      "a context request with no repo",
      { method: "POST", url: "/api/context", body: { query: "retries?" } },
      "repo is required",
    ],
  ])("answers 400 for %s", (_case, request, error) => {
    expect(
      fake(["admin"]).answer({ ...request, authorization: BEARER }),
    ).toEqual({ status: 400, body: { error } });
  });

  it("answers 400 for the loop deploy, which lore-api does not have, on a resume", () => {
    expect(
      fake(["admin"]).answer({
        method: "DELETE",
        url: "/api/repos/acme/payments/loops/deploy/pause",
        authorization: BEARER,
      }),
    ).toEqual({ status: 400, body: { error: "unknown loop deploy" } });
  });

  it("answers 400 for the loop deploy on a switch", () => {
    expect(
      fake(["admin"]).answer({
        method: "PUT",
        url: "/api/repos/acme/payments/loops/deploy",
        authorization: BEARER,
        body: { enabled: true },
      }),
    ).toEqual({ status: 400, body: { error: "unknown loop deploy" } });
  });

  it("reads the token and its scope before the body: an episode with no content is 401 with no token, 403 for a read token and 400 for a write token", () => {
    const episode = (authorization?: string, scopes?: Scope[]) =>
      fake(scopes).answer({
        method: "POST",
        url: "/api/episode",
        authorization,
        body: {},
      }).status;

    expect([episode(), episode(BEARER, ["read"]), episode(BEARER)]).toEqual([
      401, 403, 400,
    ]);
  });

  it("starts the first line of a seed that holds run-1 and run-3 as run-2, the next as run-4", () => {
    const [seeded] = ACME.runs ?? [];
    const lore = createFakeLore(
      { ...ACME, runs: [seeded, { ...seeded, id: "run-3" }] },
      { token: TOKEN },
    );
    const start = () =>
      lore.answer({
        method: "POST",
        url: "/api/floor/assembly-lines/triage/start",
        authorization: BEARER,
        body: { repo: "acme/payments", startItems: {} },
      }).body;

    expect([start(), start()]).toMatchObject([
      { run: { id: "run-2" } },
      { run: { id: "run-4" } },
    ]);
  });

  it.each(["0", "two", "1.5"])(
    "answers 400 for a run list whose limit is %s",
    (limit) => {
      expect(
        fake().answer({
          method: "GET",
          url: `/api/floor-runs?limit=${limit}`,
          authorization: BEARER,
        }),
      ).toEqual({
        status: 400,
        body: { error: "limit must be a whole number above zero" },
      });
    },
  );

  it("answers 500 with the error's message for a path it cannot decode", () => {
    expect(
      fake().answer({
        method: "GET",
        url: "/api/assembly-runs/%E0%A4%A",
        authorization: BEARER,
      }),
    ).toEqual({ status: 500, body: { error: "URI malformed" } });
  });

  it("starts acme/billing nothing and hands the next start run-3", () => {
    const lore = fake();
    const start = (repo: string) =>
      lore.answer({
        method: "POST",
        url: "/api/floor/assembly-lines/triage/start",
        authorization: BEARER,
        body: { repo, startItems: {} },
      });

    expect([
      start("acme/billing").status,
      start("acme/payments"),
    ]).toMatchObject([404, { status: 200, body: { run: { id: "run-3" } } }]);
  });

  it("refuses to start with a seed whose run has no line", () => {
    expect(() =>
      createFakeLore({ runs: [{ id: "run-1" }] }, { token: TOKEN }),
    ).toThrow(
      new Error(
        "invalid seed at runs.0.line: Invalid input: expected string, received undefined",
      ),
    );
  });

  it("stamps what it writes with the clock when no time is named", () => {
    const { body } = fake().answer({
      method: "POST",
      url: "/api/memory",
      authorization: BEARER,
      body: { action: "write", key: "k", value: "v" },
    });

    expect((body as { created_at: string }).created_at).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );
  });
});
