import Hapi from "@hapi/hapi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FloorProblem,
  type RunView,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { recordedFloor } from "@re-cinq/lore-shared/floor/recorded-floor.js";
import {
  RunStartRefusal,
  withRunStarts,
} from "@re-cinq/lore-shared/floor/run-starts.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { routeList } from "../../route-list.js";
import type { LineStartDeps } from "./line-start.js";
import { lineStartRoute } from "./line-start-route.js";
import { startThroughRuns } from "./line-start-deps.js";

const NO_OWNERS = { listed: [], otherScopes: [], ownVersions: [] };

const TOKEN = "line-start-token";
const LINE = "00-request-intake";
const URL = `/api/floor/assembly-lines/${LINE}/start`;
const BODY = {
  repo: "github.com/acme/app",
  startItems: {
    issue_url: {
      kind: "value",
      ref: "https://github.com/acme/app/issues/3",
      by: "poller",
    },
  },
};

const RUN: RunView = {
  id: "run-1",
  lineId: LINE,
  lineHash: "hash-1",
  repo: "github.com/acme/app",
  subjectKey: "issue:3",
  startItems: {},
  createdAt: "2026-12-03T10:00:00.000Z",
  outcome: null,
  reason: null,
  finishedAt: null,
};

interface Touched {
  touched: string[];
}

function depsWith(
  overrides: Partial<LineStartDeps> = {},
): LineStartDeps & Touched {
  const touched: string[] = [];
  const touch =
    <T>(name: string, answer: () => T) =>
    async (): Promise<T> => {
      touched.push(name);

      return answer();
    };

  return {
    touched,
    tokens: [TOKEN],
    repos: ["acme/app"],
    lineOwners: touch("lineOwners", () => NO_OWNERS),
    shippedLines: touch("shippedLines", () => new Set(["implementation-loop"])),
    packLines: touch("packLines", () => new Set<string>()),
    floorConfigured: true,
    isOnboarded: touch("isOnboarded", () => true),
    repoRecord: touch("repoRecord", () => ({ githubId: 77, settings: {} })),
    starterOf: touch("starterOf", () => ({ open: true, githubId: 4242 })),
    permissionOf: touch("permissionOf", () => "write"),
    isLoreApp: touch("isLoreApp", () => false),
    commentOf: touch("commentOf", () => null),
    commentDays: 14,
    now: () => new Date("2026-12-18T12:00:00Z"),
    notice: touch("notice", () => undefined),
    start: touch("start", () => ({ run: RUN, joined: false })),
    runStart: touch("runStart", () => null),
    audit: touch("audit", () => undefined),
    ...overrides,
  };
}

async function post(
  deps: LineStartDeps,
  {
    headers = { authorization: `Bearer ${TOKEN}` },
    payload = JSON.stringify(BODY),
    url = URL,
  }: { headers?: Record<string, string>; payload?: string; url?: string } = {},
) {
  const server = await serverWith(deps);

  return server.inject({
    method: "POST",
    url,
    headers: { "content-type": "application/json", ...headers },
    payload,
  });
}

async function serverWith(deps: LineStartDeps): Promise<Hapi.Server> {
  const server = Hapi.server();

  server.route(lineStartRoute(() => null, deps));
  await server.initialize();

  return server;
}

describe("POST /api/floor/assembly-lines/{lineId}/start", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("answers 404 to a request with x-forwarded-for, before reading its bearer", async () => {
    const deps = depsWith();
    const proxies: Record<string, string>[] = [
      { "x-forwarded-for": "203.0.113.7" },
      { "x-real-ip": "203.0.113.7" },
      { forwarded: "for=203.0.113.7" },
    ];
    const answers = await Promise.all(
      proxies.map((proxied) =>
        post(deps, {
          headers: { authorization: `Bearer ${TOKEN}`, ...proxied },
        }),
      ),
    );

    expect({
      statuses: answers.map((answer) => answer.statusCode),
      touched: deps.touched,
    }).toEqual({ statuses: [404, 404, 404], touched: [] });
  });

  it("answers a refusal as application/problem+json with title, status and detail", async () => {
    const answer = await post(depsWith(), { headers: {} });

    expect({
      status: answer.statusCode,
      type: answer.headers["content-type"],
      body: answer.result,
    }).toEqual({
      status: 401,
      type: expect.stringMatching(/^application\/problem\+json/),
      body: {
        type: "about:blank",
        title: "unauthorized",
        status: 401,
        detail: expect.any(String),
      },
    });
  });

  it("logs a refusal with its status, title and line id, and never the bearer or the body", async () => {
    await post(depsWith(), { headers: { authorization: "Bearer wrong" } });

    expect(warn.mock.calls).toEqual([
      [`[line-start] refused 401 unauthorized for "${LINE}"`],
    ]);
  });

  it("logs a line id holding a newline as one quoted line, so it cannot forge a second log line", async () => {
    await post(depsWith(), {
      headers: {},
      url: "/api/floor/assembly-lines/x%0A%5Bline-start%5D%20refused%20200%20ok%20for%20y/start",
    });

    expect(warn.mock.calls.map((call: unknown[]) => String(call[0]))).toEqual([
      '[line-start] refused 401 unauthorized for "x\\n[line-start] refused 200 ok for y"',
    ]);
  });

  it("logs at most 100 characters of a long line id", async () => {
    await post(depsWith(), {
      headers: {},
      url: `/api/floor/assembly-lines/${"a".repeat(500)}/start`,
    });

    expect(warn.mock.calls).toEqual([
      [`[line-start] refused 401 unauthorized for "${"a".repeat(100)}"`],
    ]);
  });

  it("answers 401 to a wrong bearer while Lore's own lines cannot be read, and never reads them", async () => {
    let reads = 0;
    const answer = await post(
      depsWith({
        shippedLines: () => {
          reads += 1;

          return Promise.reject(new Error("floor-pipelines is missing"));
        },
      }),
      { headers: { authorization: "Bearer wrong" } },
    );

    expect({ status: answer.statusCode, reads }).toEqual({
      status: 401,
      reads: 0,
    });
  });

  it("answers 500 internal_error, and logs it, when the floor refuses Lore's own token with 401 or 403", async () => {
    const statuses: number[] = [];
    const touched: string[] = [];

    for (const status of [401, 403]) {
      const refusal = new FloorProblem(
        { type: "about:blank", title: "forbidden", status },
        { method: "POST", path: `/assembly-lines/${LINE}/start` },
      );
      const deps = depsWith({ start: () => Promise.reject(refusal) });

      statuses.push((await post(deps)).statusCode);
      touched.push(...deps.touched);
    }

    expect({
      statuses,
      audited: touched.filter((name) => name === "audit"),
      logged: error.mock.calls.map((call: unknown[]) => String(call[0])),
    }).toEqual({
      statuses: [500, 500],
      audited: [],
      logged: [
        `[line-start] failed to start "${LINE}"`,
        `[line-start] failed to start "${LINE}"`,
      ],
    });
  });

  it("answers a start with 200 and the floor's StartedRun as JSON", async () => {
    const answer = await post(depsWith());

    expect({
      status: answer.statusCode,
      type: answer.headers["content-type"],
      body: JSON.parse(answer.payload) as unknown,
    }).toEqual({
      status: 200,
      type: expect.stringMatching(/^application\/json/),
      body: { run: RUN, joined: false },
    });
  });

  it("answers a body that is not JSON as an invalid_body problem document, and starts nothing", async () => {
    const deps = depsWith();
    const answer = await post(deps, {
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: "{not json",
    });

    expect({
      status: answer.statusCode,
      type: answer.headers["content-type"],
      title: (answer.result as { title: string }).title,
      touched: deps.touched,
    }).toEqual({
      status: 400,
      type: expect.stringMatching(/^application\/problem\+json/),
      title: "invalid_body",
      touched: [],
    });
  });

  it("answers a body over the size limit with 413 as an invalid_body problem document", async () => {
    const answer = await post(depsWith(), {
      payload: JSON.stringify({ ...BODY, pad: "x".repeat(1_100_000) }),
    });

    expect({
      status: answer.statusCode,
      type: answer.headers["content-type"],
      body: answer.result,
    }).toEqual({
      status: 413,
      type: expect.stringMatching(/^application\/problem\+json/),
      body: expect.objectContaining({ title: "invalid_body", status: 413 }),
    });
  });

  it("answers 401 unauthorized before reading the body when the bearer is wrong or missing, however large or malformed the body", async () => {
    const deps = depsWith();
    const oversized = JSON.stringify({ ...BODY, pad: "x".repeat(1_100_000) });
    const requests: { headers: Record<string, string>; payload: string }[] = [
      { headers: { authorization: "Bearer wrong" }, payload: oversized },
      { headers: { authorization: "Bearer wrong" }, payload: "{not json" },
      { headers: {}, payload: oversized },
      { headers: {}, payload: "{not json" },
    ];
    const answers = await Promise.all(
      requests.map((request) => post(deps, request)),
    );

    expect({
      answers: answers.map((answer) => ({
        status: answer.statusCode,
        type: answer.headers["content-type"],
        title: (answer.result as { title: string }).title,
      })),
      touched: deps.touched,
      logged: warn.mock.calls,
    }).toEqual({
      answers: Array(4).fill({
        status: 401,
        type: expect.stringMatching(/^application\/problem\+json/),
        title: "unauthorized",
      }),
      touched: [],
      logged: Array(4).fill([
        `[line-start] refused 401 unauthorized for "${LINE}"`,
      ]),
    });
  });

  it("answers a proxied request 404 before its bearer, even with a wrong bearer and a malformed body", async () => {
    const answer = await post(depsWith(), {
      headers: {
        authorization: "Bearer wrong",
        "x-forwarded-for": "203.0.113.7",
      },
      payload: "{not json",
    });

    expect({ status: answer.statusCode, logged: warn.mock.calls }).toEqual({
      status: 404,
      logged: [],
    });
  });

  it("answers 500 internal_error as a problem document and logs the line id when the audit fails after the start", async () => {
    const auditDown = new Error("audit_log is down");
    const answer = await post(
      depsWith({
        audit: () => Promise.reject(auditDown),
      }),
    );

    expect({
      status: answer.statusCode,
      type: answer.headers["content-type"],
      body: answer.result,
      logged: error.mock.calls,
    }).toEqual({
      status: 500,
      type: expect.stringMatching(/^application\/problem\+json/),
      body: expect.objectContaining({ title: "internal_error", status: 500 }),
      logged: [[expect.stringContaining(LINE), auditDown]],
    });
  });

  it("answers 500 internal_error to a run start refusal from the floor client, inventing no code of its own", async () => {
    const answer = await post(
      depsWith({
        start: () => Promise.reject(new RunStartRefusal("no started_by")),
      }),
    );

    expect([
      answer.statusCode,
      (answer.result as { title: string }).title,
    ]).toEqual([500, "internal_error"]);
  });

  it("answers a line the floor does not have with the floor's own status and detail", async () => {
    const { floor } = recordedFloor(
      () =>
        new Response(
          JSON.stringify({
            type: "about:blank",
            title: "Bad Request",
            status: 400,
            detail: `no line named "${LINE}"`,
          }),
          {
            status: 400,
            headers: { "content-type": "application/problem+json" },
          },
        ),
    );
    const answer = await post(
      depsWith({
        start: startThroughRuns(async (repo) => new FloorRuns(repo, floor)),
      }),
    );

    expect({ status: answer.statusCode, body: answer.result }).toEqual({
      status: 400,
      body: {
        type: "about:blank",
        title: "Bad Request",
        status: 400,
        detail: `no line named "${LINE}"`,
      },
    });
  });

  it("cancels the run it created once, logs it, and answers 500 internal_error when the start could not be recorded", async () => {
    const unrecorded = floorRecordingNothing();
    const answer = await post(depsWith({ start: unrecorded.start }));

    expect({
      status: answer.statusCode,
      title: (answer.result as { title: string }).title,
      cancels: unrecorded.cancels(),
      logged: error.mock.calls.map((call: unknown[]) => String(call[0])),
    }).toEqual({
      status: 500,
      title: "internal_error",
      cancels: [
        {
          path: "/assembly-runs/run-1/cancel",
          body: { reason: "start not recorded" },
        },
      ],
      logged: [
        `[line-start] the start of run run-1 on line "${LINE}" for github.com/acme/app could not be recorded, so the run is cancelled`,
        `[line-start] failed to start "${LINE}"`,
      ],
    });
  });

  it("still answers 500 internal_error, and logs both failures, when the run cannot be cancelled either", async () => {
    const unrecorded = floorRecordingNothing(
      new Response(
        JSON.stringify({ title: "Service Unavailable", status: 503 }),
        {
          status: 503,
        },
      ),
    );
    const answer = await post(depsWith({ start: unrecorded.start }));

    expect({
      status: answer.statusCode,
      cancels: unrecorded.cancels().length,
      logged: error.mock.calls.map((call: unknown[]) => String(call[0])),
    }).toEqual({
      status: 500,
      cancels: 1,
      logged: [
        `[line-start] the start of run run-1 on line "${LINE}" for github.com/acme/app could not be recorded, so the run is cancelled`,
        `[line-start] run run-1 could not be cancelled after its start went unrecorded: it is open with no recorded start`,
        `[line-start] failed to start "${LINE}"`,
      ],
    });
  });

  it("cancels nothing when the floor refuses the start, with a 400 or a 503, since no run was created", async () => {
    const statuses: number[] = [];
    const cancels: string[] = [];

    for (const status of [400, 503]) {
      const { floor, requests } = recordedFloor((request) =>
        request.path.endsWith("/start")
          ? new Response(
              JSON.stringify({ type: "about:blank", title: "refused", status }),
              {
                status,
                headers: { "content-type": "application/problem+json" },
              },
            )
          : { id: "run-1" },
      );

      statuses.push(
        (
          await post(
            depsWith({
              start: startThroughRuns(
                async (repo) => new FloorRuns(repo, floor),
              ),
            }),
          )
        ).statusCode,
      );
      cancels.push(
        ...requests
          .filter((request) => request.path.endsWith("/cancel"))
          .map((request) => request.path),
      );
    }

    expect({ statuses, cancels }).toEqual({
      statuses: [400, 503],
      cancels: [],
    });
  });

  it("is the only route under /api/floor/assembly-lines, and declares no bearer scope", () => {
    const routes = routeList(() => null).filter((route) =>
      route.path.startsWith("/api/floor/assembly-lines"),
    );

    expect(
      routes.map((route) => ({
        method: route.method,
        path: route.path,
        auth: route.options && "auth" in route.options && route.options.auth,
        bearerScope: (
          route.options as { plugins?: Record<string, unknown> } | undefined
        )?.plugins?.["bearer-scope"],
      })),
    ).toEqual([
      {
        method: "POST",
        path: "/api/floor/assembly-lines/{lineId}/start",
        auth: false,
        bearerScope: undefined,
      },
    ]);
  });
});

function floorRecordingNothing(cancelAnswer: unknown = RUN) {
  const { floor, requests } = recordedFloor((request) => {
    if (request.path.endsWith("/cancel")) {
      return cancelAnswer;
    }

    return request.method === "GET"
      ? { run: RUN, bag: {} }
      : { run: RUN, joined: false };
  });
  const recording = withRunStarts(floor, {
    githubRepoIdOf: async () => 77,
    record: () => Promise.reject(new Error("run_starts is down")),
  });

  return {
    start: startThroughRuns(async (repo) => new FloorRuns(repo, recording)),
    cancels: () =>
      requests
        .filter((request) => request.path.endsWith("/cancel"))
        .map(({ path, body }) => ({ path, body })),
  };
}
