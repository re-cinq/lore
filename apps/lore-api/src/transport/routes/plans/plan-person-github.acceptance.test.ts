import { planFloorOf } from "../../../work/plans/plan-floor.js";
import { randomBytes } from "node:crypto";
import Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { LEGACY_TOKEN } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import {
  planRun,
  planVisit,
  recordedPlanFloor,
  type PlanFloorScene,
} from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import { setAppClientWriteGuard } from "@re-cinq/lore-shared/project/lib/app-client-guard.js";
import { startSpecWork } from "../../../app/register-planning.js";
import { encryptTokenPair } from "../../../work/auth/token-cipher.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { registerPersonAppClientGuard } from "../../http/person-request-context.js";
import {
  planLifecycleRoutes,
  type PlanLifecyclePorts,
} from "./plan-lifecycle.js";
import type { PlanVerbSeams } from "./plan-verbs-for.js";
import { plansRoutes } from "./plans.js";

const REPO = "re-cinq/lore";
const PLAN_ID = "0f3c2a2e-6b1a-4c5e-9d2f-1a2b3c4d5e6f";
const SPEC_BRANCH = `refs/heads/lore/feature-planning/${PLAN_ID}`;
const APP_TOKEN = "ghs_app_installation";
const PERSON_TOKEN = "ghu_person_access";
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const SESSION = { authorization: "Bearer ada-session" };
const SERVICE = { authorization: `Bearer ${LEGACY_TOKEN}` };
const NOW = new Date("2026-11-28T10:00:00.000Z");
const WRITE_SPACING_MS = 600_000;

let clockMs = NOW.getTime();

function nextWriteTime(): number {
  clockMs += WRITE_SPACING_MS;

  return clockMs;
}

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

type Status = "draft" | "approved";

const planRow = (status: Status) => ({
  id: PLAN_ID,
  repo: REPO,
  title: "Faster checkout",
  type: "feature",
  template_version: 1,
  status,
  approval: null,
  current_version: 1,
  created_by: "ada",
  created_at: NOW,
  updated_at: NOW,
});

const REFINE = {
  actor: "ada",
  slot: "intent",
  title: "Intent",
  baseHash: "3f9a",
  inputs: {},
  uses: {},
};
const RUN_STARTS: { verb: string; status: Status; payload: object }[] = [
  {
    verb: "drafting",
    status: "draft",
    payload: { known: "Slow checkout.", createdBy: "ada" },
  },
  { verb: "refine", status: "draft", payload: REFINE },
  { verb: "prototype", status: "draft", payload: { actor: "ada" } },
  { verb: "spec-work", status: "approved", payload: { createdBy: "ada" } },
  { verb: "approve", status: "draft", payload: { approvedBy: "ada" } },
];
const WAITING_ON_SPEC_PR: PlanFloorScene = {
  runs: [
    planRun({
      subjectKey: `plan_id:${PLAN_ID}`,
      startItems: {
        repo: {
          kind: "git",
          ref: `github.com/${REPO}@lore/feature-planning/${PLAN_ID}`,
          by: "lore",
        },
        plan_id: { kind: "value", ref: PLAN_ID, by: "lore" },
      },
    }),
  ],
  visits: {
    "run-open": [
      planVisit("open-spec-pr", {
        outcome: "success",
        produced: { pr_url: "https://github.com/re-cinq/lore/pull/7" },
      }),
      planVisit("merged", null),
    ],
  },
};

describe("A person's plan verbs act on GitHub as that person (FR-290, FR-311)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: nextWriteTime(), toFake: ["Date"] });
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.GITHUB_TOKEN = APP_TOKEN;
    process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
    process.env.GITHUB_APP_CLIENT_ID = "Iv1.testclient";
    process.env.GITHUB_APP_CLIENT_SECRET = "app-client-secret";
    delete process.env.GITHUB_APP_ID;
    delete process.env.GITHUB_APP_PRIVATE_KEY;
    delete process.env.LORE_DGRAPH_HTTP;
  });

  afterEach(() => {
    vi.useRealTimers();
    setAppClientWriteGuard(null);
    setPool(null as never);
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
  });

  it("starts the first draft of a plan a signed-in person asks for, cutting the plan's spec branch with that person's token", async () => {
    const scene = lore("draft");
    const reply = await scene.post("drafting", SESSION, RUN_STARTS[0].payload);

    expect({
      status: reply.statusCode,
      body: reply.result,
      githubWrites: scene.githubWrites,
      runsStarted: scene.runsStarted(),
    }).toEqual({
      status: 202,
      body: { task_id: "run-new" },
      githubWrites: [
        { request: `POST /repos/${REPO}/git/refs`, actor: "person" },
      ],
      runsStarted: 1,
    });
  });

  it("cuts the spec branch with the person's token on every plan verb a person starts a run with: drafting, refine, prototype, spec-work and approve", async () => {
    const outcomes = [];

    for (const { verb, status, payload } of RUN_STARTS) {
      const scene = lore(status);
      const reply = await scene.post(verb, SESSION, payload);

      outcomes.push({
        verb,
        answered: reply.statusCode < 300,
        githubWrites: scene.githubWrites,
        runsStarted: scene.runsStarted(),
      });
    }

    expect(outcomes).toEqual(
      RUN_STARTS.map(({ verb }) => ({
        verb,
        answered: true,
        githubWrites: [
          { request: `POST /repos/${REPO}/git/refs`, actor: "person" },
        ],
        runsStarted: 1,
      })),
    );
  });

  it("reads the spec PR's review threads with the person's token when a signed-in person asks for a spec rework", async () => {
    const scene = lore("approved", WAITING_ON_SPEC_PR);
    const reply = await scene.post("spec-rework", SESSION, { actor: "ada" });

    expect({
      status: reply.statusCode,
      githubWrites: scene.githubWrites,
    }).toEqual({
      status: 202,
      githubWrites: [{ request: "POST /graphql", actor: "person" }],
    });
  });

  it("refuses the draft with 403 to a signed-in person with no stored GitHub token, cutting no branch as the App and starting no run", async () => {
    const scene = lore("draft", {}, sessionWithoutStoredToken("draft"));
    const reply = await scene.post("drafting", SESSION, RUN_STARTS[0].payload);

    expect({
      status: reply.statusCode,
      githubWrites: scene.githubWrites,
      runsStarted: scene.runsStarted(),
    }).toEqual({ status: 403, githubWrites: [], runsStarted: 0 });
  });

  it("cuts the spec branch as the App when a service token asks for the draft", async () => {
    const scene = lore("draft");
    const reply = await scene.post("drafting", SERVICE, RUN_STARTS[0].payload);

    expect({
      status: reply.statusCode,
      githubWrites: scene.githubWrites,
    }).toEqual({
      status: 202,
      githubWrites: [{ request: `POST /repos/${REPO}/git/refs`, actor: "app" }],
    });
  });
});

interface GithubWrite {
  request: string;
  actor: "person" | "app" | "other";
}

function lore(
  status: Status,
  floorScene: PlanFloorScene = {},
  pool: Pool = sessionPool(status),
) {
  const recorded = recordedPlanFloor(floorScene);
  const githubWrites: GithubWrite[] = [];
  const server = planServer(pool, {
    livePlan: async () => ({ meta: planRow(status) as never, blocks: [] }),
    floor: planFloorOf(recorded.floor),
    pool: () => pool,
  });

  vi.setSystemTime(nextWriteTime());
  globalThis.fetch = githubStub(githubWrites);

  return {
    githubWrites,
    runsStarted: () =>
      recorded.requests.filter(({ path }) => path.endsWith("/start")).length,
    post: (verb: string, headers: Record<string, string>, payload: object) =>
      server.inject({
        method: "POST",
        url: `/api/repos/${REPO}/plans/${PLAN_ID}/${verb}`,
        headers,
        payload,
      }),
  };
}

function planServer(pool: Pool, seams: PlanVerbSeams): Hapi.Server {
  const server = Hapi.server();

  setPool(pool as never);
  registerBearerScope(server, () => pool);
  registerPersonAppClientGuard(server);
  server.route([
    ...plansRoutes(() => pool, seams),
    ...planLifecycleRoutes({
      ...seams,
      service: service(seams),
      getPool: () => pool,
    }),
  ]);

  return server;
}

function service(seams: PlanVerbSeams): PlanLifecyclePorts["service"] {
  const approved = { ...planRow("approved"), createdBy: "ada" };

  return {
    approvePlan: async () => {
      await startSpecWork(approved as never, seams);

      return approved;
    },
    reopenPlan: async () => planRow("draft"),
  } as unknown as PlanLifecyclePorts["service"];
}

function sessionPool(status: Status): Pool {
  const sealed = encryptTokenPair(
    { accessToken: PERSON_TOKEN },
    ENCRYPTION_KEY,
  );

  return poolAnswering(status, [storedTokenRow(sealed)]);
}

function sessionWithoutStoredToken(status: Status): Pool {
  return poolAnswering(status, []);
}

function poolAnswering(status: Status, storedTokens: object[]): Pool {
  return {
    query: async (sql: string) => {
      if (readsStoredToken(sql)) {
        return { rows: storedTokens };
      }

      if (sql.includes("pipeline.api_tokens")) {
        return { rows: [sessionRow()] };
      }

      return { rows: sql.includes("FROM lore.plans") ? [planRow(status)] : [] };
    },
  } as unknown as Pool;
}

function readsStoredToken(sql: string): boolean {
  return (
    sql.includes("pipeline.user_session_tokens") &&
    !sql.startsWith("UPDATE pipeline.api_tokens")
  );
}

function storedTokenRow(sealed: string) {
  return {
    tokenId: "session-1",
    encryptedTokens: sealed,
    accessTokenExpiresAt: new Date("2100-01-01T00:00:00.000Z"),
    refreshTokenExpiresAt: null,
    refreshingUntil: null,
  };
}

function sessionRow() {
  return {
    id: "session-1",
    scopes: ["admin"],
    kind: "user",
    github_id: "4242",
    login: "ada",
    displayName: "Ada",
    avatarUrl: null,
    repos: [REPO],
    github_repo_ids: [],
    reposRefreshedAt: NOW,
    membership_checked_at: NOW,
    startedAt: NOW,
    expiresAt: null,
  };
}

const REVIEW_THREADS = {
  data: {
    repository: {
      pullRequest: {
        reviewThreads: {
          nodes: [],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    },
  },
};

const REVIEW = {
  id: 1,
  body: "The spec leaves the timeout out.",
  state: "CHANGES_REQUESTED",
  user: { login: "grace" },
  commit_id: "abc123",
  submitted_at: "2026-11-27T10:00:00Z",
};
const GITHUB_READS: [RegExp, unknown][] = [
  [/^\/repos\/[^/]+\/[^/]+$/, { default_branch: "main" }],
  [/\/git\/ref\/heads\/main$/, { object: { sha: "abc123" } }],
  [/\/pulls\/7\/reviews$/, [REVIEW]],
  [/\/(pulls|issues)\/7\/comments$/, []],
];

function githubStub(writes: GithubWrite[]): typeof fetch {
  return async (input, init) => {
    const request = new Request(input as RequestInfo, init);
    const path = decodeURIComponent(new URL(request.url).pathname);

    if (request.method !== "GET") {
      writes.push({
        request: `${request.method} ${path}`,
        actor: actorOf(request.headers.get("authorization") ?? ""),
      });

      return json(
        path === "/graphql" ? REVIEW_THREADS : { ref: SPEC_BRANCH },
        201,
      );
    }
    const read = GITHUB_READS.find(([pattern]) => pattern.test(path));

    return read ? json(read[1]) : json({ message: "Not Found" }, 404);
  };
}

function actorOf(authorization: string): GithubWrite["actor"] {
  if (authorization.includes(PERSON_TOKEN)) {
    return "person";
  }

  return authorization.includes(APP_TOKEN) ? "app" : "other";
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
