import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  answerPoolQueries,
  type AnsweredPool,
} from "../../test-helpers/station-pool.fixtures.js";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getPool,
  initPool,
  resetPool,
} from "@re-cinq/lore-shared/db/pg-pool.js";
import { startEnrolStation } from "./station.js";

const FLOOR_URL = "http://floor.test";
const LORE_API_URL = "http://lore-api.test";
const APP_TOKEN = "ghs_enrol_app_token";
const STATION_TOKEN = "lore_station_service_token";
const REPO_SECRET_PUBLIC_KEY = randomBytes(32).toString("base64");
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
let pool: AnsweredPool;
let carriedFirst: "true" | "false" = "false";
let renamedOnGithubTo: string | undefined;
let githubCalls: string[] = [];

describe("onboard-enrol station LORE_CI_AUTH variable (FR-448)", () => {
  beforeEach(() => {
    configureEnv();
    renamedOnGithubTo = undefined;
    githubCalls = [];
    pool = answerPoolQueries(initPool());
  });

  afterEach(() => {
    resetPool();
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it("sets the repository Actions variable LORE_CI_AUTH to identity on an install set to true", async () => {
    const { variables, report } = await runEnrol({ ciAuth: "identity" });

    expect({
      outcome: report.outcome,
      ciAuthVariable: variables.get("LORE_CI_AUTH"),
    }).toEqual({
      outcome: "success",
      ciAuthVariable: "identity",
    });
  }, 60_000);

  it("sets the repository Actions variable LORE_CI_AUTH to token on an install set to false", async () => {
    const { variables, report } = await runEnrol({ ciAuth: "token" });

    expect({
      outcome: report.outcome,
      ciAuthVariable: variables.get("LORE_CI_AUTH"),
    }).toEqual({
      outcome: "success",
      ciAuthVariable: "token",
    });
  }, 60_000);

  it("reports LORE_CI_AUTH in the onboarding attention gap when setting the variable fails", async () => {
    const { report } = await runEnrol({
      ciAuth: "identity",
      failVariable: "LORE_CI_AUTH",
    });
    const produced = report.produced as { attention?: string } | undefined;

    expect({
      outcome: report.outcome,
      attention: produced?.attention ?? "",
    }).toEqual({
      outcome: "success",
      attention: expect.stringContaining("LORE_CI_AUTH"),
    });
  }, 60_000);

  it("writes the onboard_enrol_started and onboard_enrol_finished rows of a first onboarding a token started, naming schedule, the repository's GitHub id, the task and the run", async () => {
    pool = answerPoolQueries(getPool(), { merged: false });
    const loreApi = await listeningLoreApi({ ok: true });

    process.env.LORE_API_URL = loreApi.url;
    await runEnrol({ first: true, ciAuth: "token" }).finally(() =>
      loreApi.close(),
    );

    expect(
      enrolRows(pool).map(([event, task, repo, actor, payload]) => ({
        event,
        task,
        repo,
        actor,
        run: (JSON.parse(String(payload)) as { run_id: string }).run_id,
        repoId: (JSON.parse(String(payload)) as { github_repo_id: number })
          .github_repo_id,
      })),
    ).toEqual(
      ["onboard_enrol_started", "onboard_enrol_finished"].map((event) => ({
        event,
        task: "task-1",
        repo: "acme/new-repo",
        actor: "schedule",
        run: "run-1",
        repoId: 9001,
      })),
    );
  }, 60_000);

  it("asks lore-api for the webhook of a first onboarding with the stations' own token, reports the one it could not set under Needs attention, and still succeeds", async () => {
    pool = answerPoolQueries(getPool(), { merged: false });
    const loreApi = await listeningLoreApi({
      ok: false,
      reason: "app_no_webhook_permission",
    });

    process.env.LORE_API_URL = loreApi.url;
    const { report } = await runEnrol({ first: true, ciAuth: "token" }).finally(
      () => loreApi.close(),
    );
    const produced = report.produced as { attention?: string } | undefined;

    expect({
      outcome: report.outcome,
      asked: loreApi.asked,
      attention: produced?.attention ?? "",
    }).toEqual({
      outcome: "success",
      asked: [
        {
          request: "POST /api/repos/acme/new-repo/onboarding/webhook",
          authorization: `Bearer ${STATION_TOKEN}`,
        },
      ],
      attention: expect.stringContaining(
        "the repository's webhook could not be set: app_no_webhook_permission",
      ),
    });
  }, 60_000);

  it("makes every GitHub call of an enrolment on acme/renamed-repo, the name GitHub answers for the id of a run started on acme/new-repo, and none on the old name but the read that resolves it, while lore-api is asked for the row acme/new-repo and the audit rows name it", async () => {
    renamedOnGithubTo = "acme/renamed-repo";
    const loreApi = await listeningLoreApi({ ok: true });

    process.env.LORE_API_URL = loreApi.url;
    const { report } = await runEnrol({ ciAuth: "token", first: true }).finally(
      () => loreApi.close(),
    );
    const onOldName = githubCalls.filter((call) =>
      call.includes("/repos/acme/new-repo"),
    );

    expect({
      outcome: report.outcome,
      onOldName,
      writesOnNewName: githubCalls.some(
        (call) =>
          !call.startsWith("GET ") &&
          call.includes("/repos/acme/renamed-repo/"),
      ),
      namesCalled: [
        ...new Set(
          githubCalls.map((call) => call.split("/").slice(2, 4).join("/")),
        ),
      ].sort(),
      askedOfLoreApi: loreApi.asked
        .map(({ request }) => request)
        .filter((request) => request.endsWith("/onboarding/webhook")),
      webhookBody: loreApi.bodies.filter((body) =>
        body.includes("github_repo"),
      ),
      auditedRepos: [
        ...new Set(
          enrolRows(pool).map(
            (row) => /acme\/[a-z-]+/.exec(JSON.stringify(row))?.[0],
          ),
        ),
      ],
    }).toEqual({
      outcome: "success",
      onOldName: ["GET /repos/acme/new-repo"],
      writesOnNewName: true,
      namesCalled: ["acme/new-repo", "acme/renamed-repo"],
      askedOfLoreApi: ["POST /api/repos/acme/new-repo/onboarding/webhook"],
      webhookBody: ['{"github_repo":"acme/renamed-repo"}'],
      auditedRepos: ["acme/new-repo"],
    });
  }, 60_000);

  it("still sets the webhook, as a first onboarding, in a run queued as one whose repository's row was marked onboarded before the station ran", async () => {
    const loreApi = await listeningLoreApi({ ok: true });

    process.env.LORE_API_URL = loreApi.url;
    const { report } = await runEnrol({ ciAuth: "token", first: true }).finally(
      () => loreApi.close(),
    );

    expect({
      outcome: report.outcome,
      asked: loreApi.asked.map(({ request }) => request),
      auditedAsFirst: enrolRows(pool).map((row) =>
        JSON.stringify(row).includes('\\"first_onboarding\\":true'),
      ),
    }).toEqual({
      outcome: "success",
      asked: ["POST /api/repos/acme/new-repo/onboarding/webhook"],
      auditedAsFirst: [true, true],
    });
  }, 60_000);

  it("stops a run queued as a first onboarding before a pull request when its CI could not reach Lore, also after the repository's row was marked onboarded", async () => {
    const loreApi = await listeningLoreApi({ ok: true });

    process.env.LORE_API_URL = loreApi.url;
    const { report } = await runEnrol({
      ciAuth: "identity",
      failVariable: "LORE_CI_AUTH",
      first: true,
    }).finally(() => loreApi.close());

    expect(report).toMatchObject({
      outcome: "failed",
      error: expect.stringContaining(
        "no pull request is opened for acme/new-repo",
      ),
    });
  }, 60_000);

  it("asks lore-api for no webhook in a run queued as an Update setup, also when the repository's row says its onboarding pull request has not merged", async () => {
    pool = answerPoolQueries(getPool(), { merged: false });
    const loreApi = await listeningLoreApi({ ok: true });

    process.env.LORE_API_URL = loreApi.url;
    const { report } = await runEnrol({
      ciAuth: "identity",
      failVariable: "LORE_CI_AUTH",
    }).finally(() => loreApi.close());

    expect({ outcome: report.outcome, asked: loreApi.asked }).toEqual({
      outcome: "success",
      asked: [],
    });
  }, 60_000);

  it("asks lore-api for no webhook in the Update setup of a repository whose onboarding pull request has merged", async () => {
    const loreApi = await listeningLoreApi({ ok: true });

    process.env.LORE_API_URL = loreApi.url;
    const { report } = await runEnrol({ ciAuth: "token" }).finally(() =>
      loreApi.close(),
    );

    expect({ outcome: report.outcome, asked: loreApi.asked }).toEqual({
      outcome: "success",
      asked: [],
    });
  }, 60_000);

  it("fails a first onboarding, so the line opens no pull request, when LORE_CI_AUTH could not be set", async () => {
    pool = answerPoolQueries(getPool(), { merged: false });
    const loreApi = await listeningLoreApi({ ok: true });

    process.env.LORE_API_URL = loreApi.url;
    const { report } = await runEnrol({
      first: true,
      ciAuth: "identity",
      failVariable: "LORE_CI_AUTH",
    }).finally(() => loreApi.close());

    expect(report).toMatchObject({
      outcome: "failed",
      error:
        "no pull request is opened for acme/new-repo, because its CI could not reach Lore: the `LORE_CI_AUTH` variable was not set to the install's mode",
    });
  }, 60_000);

  it("fails and sets no variable when the onboard_enrol_started row cannot be written", async () => {
    pool = answerPoolQueries(getPool(), {
      merged: false,
      failAudit: "onboard_enrol_started",
    });
    const { report, variables } = await runEnrol({ ciAuth: "token" });

    expect({
      outcome: report.outcome,
      error: report.error,
      variables: [...variables.keys()],
    }).toEqual({
      outcome: "failed",
      error: "audit log unavailable",
      variables: [],
    });
  }, 60_000);

  it("fails and sets no variable when the run's starter no longer has write on the repository", async () => {
    pool = answerPoolQueries(getPool(), {
      merged: false,
      start: {
        start_kind: "person",
        actor_github_id: "1004",
        github_repo_id: "9001",
      },
    });
    const { report, variables } = await runEnrol({ ciAuth: "token" });

    expect({
      outcome: report.outcome,
      error: report.error,
      variables: [...variables.keys()],
      audited: pool.auditRows(),
    }).toEqual({
      outcome: "failed",
      error:
        "the person who started this onboarding (GitHub id 1004) no longer has write on acme/new-repo: GitHub answers none",
      variables: [],
      audited: [],
    });
  }, 60_000);

  it("fails and sets no variable when the repository's name resolves to another GitHub id than the run was started for", async () => {
    pool = answerPoolQueries(getPool(), {
      merged: false,
      start: {
        start_kind: "schedule",
        actor_github_id: null,
        github_repo_id: "4242",
      },
    });
    const { report, variables } = await runEnrol({ ciAuth: "token" });

    expect({
      outcome: report.outcome,
      error: report.error,
      variables: [...variables.keys()],
    }).toEqual({
      outcome: "failed",
      error:
        "acme/new-repo now names GitHub repository 9001, and this onboarding was queued for repository 4242",
      variables: [],
    });
  }, 60_000);
});

function enrolRows(answered: AnsweredPool): unknown[][] {
  return answered
    .auditRows()
    .filter(([event]) => String(event).startsWith("onboard_enrol_"));
}

async function listeningLoreApi(webhookAnswer: Record<string, unknown>) {
  const asked: Array<{ request: string; authorization?: string }> = [];
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];

    asked.push({
      request: `${req.method} ${req.url}`,
      authorization: req.headers.authorization,
    });
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      bodies.push(Buffer.concat(chunks).toString("utf8"));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(webhookAnswer));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    asked,
    bodies,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function configureEnv(): void {
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_APP_PRIVATE_KEY;
  delete process.env.GITHUB_APP_INSTALLATION_ID;
  process.env.GITHUB_TOKEN = APP_TOKEN;
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.LORE_API_URL = LORE_API_URL;
  process.env.LORE_STATION_TOKEN = STATION_TOKEN;
  process.env.LORE_INGEST_URL = "https://lore.test/ingest";
  process.env.LORE_DB_HOST = "enrol-test-database.invalid";
  process.env.LORE_DB_PORT = "5432";
  process.env.LORE_DB_NAME = "lore";
  process.env.LORE_DB_USER = "lore";
}

async function runEnrol(options: {
  ciAuth: "identity" | "token";
  failVariable?: string;
  first?: boolean;
}): Promise<{
  variables: Map<string, string>;
  report: Record<string, unknown>;
}> {
  let resolveReport: (report: Record<string, unknown>) => void = () => {};
  const reportPromise = new Promise<Record<string, unknown>>((resolve) => {
    resolveReport = resolve;
  });
  const variables = new Map<string, string>();

  carriedFirst = options.first ? "true" : "false";
  globalThis.fetch = createEnrolFetch(options, variables, resolveReport);
  const station = startEnrolStation();

  try {
    const report = await reportPromise;

    return { variables, report };
  } finally {
    await station.stop();
  }
}

function createEnrolFetch(
  options: { ciAuth: "identity" | "token"; failVariable?: string },
  variables: Map<string, string>,
  onReport: (report: Record<string, unknown>) => void,
): typeof fetch {
  let claimed = false;

  return async (input, init) => {
    const req = await resolveRequest(input, init);
    const url = new URL(req.url);

    if (url.hostname === "floor.test") {
      return handleFloor(url, req.bodyText, {
        takeClaim: () => {
          const hit = !claimed;

          claimed = true;

          return hit;
        },
        onReport,
      });
    }

    if (url.hostname === "lore-api.test" || url.hostname === "127.0.0.1") {
      return handleLoreApi(url, req.method, options.ciAuth);
    }

    if (url.hostname === "api.github.com") {
      githubCalls.push(`${req.method} ${url.pathname}`);

      return handleGithub(url, req, variables, options.failVariable);
    }

    return new Response("not found", { status: 404 });
  };
}

async function resolveRequest(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Promise<{ method: string; url: string; bodyText: string }> {
  if (input instanceof Request) {
    return requestFromInstance(input, init);
  }

  return requestFromInit(input, init);
}

async function requestFromInstance(
  input: Request,
  init: RequestInit | undefined,
): Promise<{ method: string; url: string; bodyText: string }> {
  const method = init?.method ?? input.method;

  return {
    method: method.toUpperCase(),
    url: input.url,
    bodyText: await input.clone().text(),
  };
}

function requestFromInit(
  input: string | URL,
  init: RequestInit | undefined,
): { method: string; url: string; bodyText: string } {
  const method = init?.method ?? "GET";
  const bodyText = typeof init?.body === "string" ? init.body : "";

  return {
    method: method.toUpperCase(),
    url: input.toString(),
    bodyText,
  };
}

function handleFloor(
  url: URL,
  bodyText: string,
  hooks: {
    takeClaim: () => boolean;
    onReport: (report: Record<string, unknown>) => void;
  },
): Response {
  if (url.pathname === "/events/claim") {
    return jsonResponse(hooks.takeClaim() ? [claimEvent()] : []);
  }

  if (url.pathname === "/station-runs/visit-1/brief") {
    return jsonResponse(enrolBrief());
  }

  return handleFloorEvent(url, bodyText, hooks.onReport);
}

function claimEvent(): Record<string, unknown> {
  return {
    id: "evt-1",
    name: "station_run.dispatch",
    payload: { visitId: "visit-1" },
  };
}

function enrolBrief(): Record<string, unknown> {
  return {
    visitId: "visit-1",
    runId: "run-1",
    iteration: 1,
    deadlineMinutes: 10,
    token: "visit-token",
    needs: [
      {
        name: "target",
        kind: "git",
        repoUrl: "https://github.com/acme/new-repo",
        ref: "lore/onboard/task-1",
      },
      { name: "task_id", kind: "value", value: "task-1" },
      { name: "first_onboarding", kind: "value", value: carriedFirst },
    ],
  };
}

function handleFloorEvent(
  url: URL,
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  if (url.pathname === "/events/evt-1/ack") {
    return new Response(null, { status: 204 });
  }

  if (url.pathname === "/events") {
    const parsed = JSON.parse(bodyText) as {
      payload?: { report?: Record<string, unknown> };
    };

    onReport(parsed.payload?.report ?? {});

    return jsonResponse({ ok: true }, 201);
  }

  return handleFloorFailure(url, bodyText, onReport);
}

function handleFloorFailure(
  url: URL,
  bodyText: string,
  onReport: (report: Record<string, unknown>) => void,
): Response {
  if (url.pathname === "/events/evt-1/fail") {
    const parsed = JSON.parse(bodyText) as { error?: string };

    onReport({
      outcome: "station_failed",
      error: parsed.error ?? "unknown",
    });

    return new Response(null, { status: 204 });
  }

  return new Response("not found", { status: 404 });
}

function handleLoreApi(
  url: URL,
  method: string,
  ciAuth: "identity" | "token",
): Response {
  if (
    method === "POST" &&
    /^\/api\/repos\/[^/]+\/[^/]+\/ci-token$/.test(url.pathname)
  ) {
    return jsonResponse({ token: "repo-ci-key", ci_auth: ciAuth }, 201);
  }

  if (
    method === "POST" &&
    /^\/api\/repos\/[^/]+\/[^/]+\/commit$/.test(url.pathname)
  ) {
    return jsonResponse({ ok: true }, 200);
  }

  return new Response("not found", { status: 404 });
}

function handleGithub(
  url: URL,
  req: { method: string; bodyText: string },
  variables: Map<string, string>,
  failVariable?: string,
): Response {
  if (/^\/repos\/[^/]+\/[^/]+\/labels$/.test(url.pathname)) {
    return labelResponse(req.method);
  }

  if (/^\/repos\/[^/]+\/[^/]+$/.test(url.pathname) && req.method === "GET") {
    return jsonResponse({
      id: 9001,
      full_name: renamedOnGithubTo ?? url.pathname.slice("/repos/".length),
      default_branch: "main",
    });
  }

  if (url.pathname.includes("/actions/")) {
    return handleGithubActions(url.pathname, req, variables, failVariable);
  }

  return handleGithubContents(url.pathname, req.method);
}

function labelResponse(method: string): Response {
  const isGet = method === "GET";

  return jsonResponse(isGet ? [] : { name: "label" }, isGet ? 200 : 201);
}

function handleGithubActions(
  pathname: string,
  req: { method: string; bodyText: string },
  variables: Map<string, string>,
  failVariable?: string,
): Response {
  if (pathname.endsWith("/actions/secrets/public-key")) {
    return jsonResponse({ key_id: "key-1", key: REPO_SECRET_PUBLIC_KEY });
  }

  if (pathname.includes("/actions/variables")) {
    return handleVariableRequest(pathname, req, variables, failVariable);
  }

  return new Response(null, { status: 204 });
}

function handleGithubContents(pathname: string, method: string): Response {
  if (method === "PUT" && /^\/repos\/[^/]+\/[^/]+\/contents\//.test(pathname)) {
    return jsonResponse({ content: { sha: "c0ffee" } }, 201);
  }

  return new Response("not found", { status: 404 });
}

function handleVariableRequest(
  pathname: string,
  req: { method: string; bodyText: string },
  variables: Map<string, string>,
  failVariable?: string,
): Response {
  if (req.method === "PATCH") {
    return new Response("not found", { status: 404 });
  }

  const { name, value } = parseVariablePayload(pathname, req.bodyText);

  if (failVariable && name === failVariable) {
    return jsonResponse({ message: "variable write refused" }, 500);
  }

  recordVariableWrite(variables, name, value);

  return new Response(null, { status: 201 });
}

function parseVariablePayload(
  pathname: string,
  bodyText: string,
): { name: string; value: string | undefined } {
  const body = JSON.parse(bodyText || "{}") as {
    name?: string;
    value?: string;
  };
  const fallbackName = pathname.split("/").pop() ?? "";

  return { name: body.name ?? fallbackName, value: body.value };
}

function recordVariableWrite(
  variables: Map<string, string>,
  name: string,
  value: string | undefined,
): void {
  if (name && value !== undefined) {
    variables.set(name, value);
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
