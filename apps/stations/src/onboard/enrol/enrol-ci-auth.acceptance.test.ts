import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initPool, resetPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { startEnrolStation } from "./station.js";

const FLOOR_URL = "http://floor.test";
const LORE_API_URL = "http://lore-api.test";
const APP_TOKEN = "ghs_enrol_app_token";
const STATION_TOKEN = "lore_station_service_token";
const REPO_SECRET_PUBLIC_KEY = randomBytes(32).toString("base64");
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

describe("onboard-enrol station LORE_CI_AUTH variable (FR-448)", () => {
  beforeEach(() => {
    configureEnv();
    initPool();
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
});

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
}): Promise<{
  variables: Map<string, string>;
  report: Record<string, unknown>;
}> {
  let resolveReport: (report: Record<string, unknown>) => void = () => {};
  const reportPromise = new Promise<Record<string, unknown>>((resolve) => {
    resolveReport = resolve;
  });
  const variables = new Map<string, string>();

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

    if (url.hostname === "lore-api.test") {
      return handleLoreApi(url, req.method, options.ciAuth);
    }

    if (url.hostname === "api.github.com") {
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
