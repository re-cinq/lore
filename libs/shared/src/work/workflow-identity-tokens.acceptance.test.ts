import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { enforceTrue } from "../lib/enforce.js";
import { LORE_TESTS_INSTRUCTION } from "../lib/lore-tests-instruction.js";
import { LORE_INGEST_WORKFLOW_CONTENT } from "./ingest-workflow.js";
import { TRACE_IMPACT_WORKFLOW_CONTENT } from "./trace-impact-workflow.js";

interface WorkflowStep {
  name?: string;
  env?: Record<string, string>;
  run?: string;
}

interface WorkflowJob {
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  steps?: WorkflowStep[];
}

interface ParsedWorkflow {
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  jobs?: Record<string, WorkflowJob>;
}

interface RecordedExchange {
  kind: "oidc" | "ingest" | "impact-base" | "impact";
  authHeader: string | undefined;
  audience: string | null;
}

interface RouteAnswer {
  status: number;
  body: unknown;
}

const TOKEN_ONE = "eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjE5MDAwMDAwMDF9.sig1";
const TOKEN_TWO = "eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjE5MDAwMDAwMDJ9.sig2";
const TOKEN_THREE = "eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjE5MDAwMDAwMDN9.sig3";
const TOKEN_FOUR = "eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjE5MDAwMDAwMDR9.sig4";
const TOKEN_FIVE = "eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjE5MDAwMDAwMDV9.sig5";
const TOKEN_SIX = "eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjE5MDAwMDAwMDZ9.sig6";

describe("Workflow identity tokens (T008)", () => {
  it("ingest job grants id-token write, requests an identity token with the install address as audience, and sends it on POST /api/ingest", async () => {
    const workflow = parseWorkflow(LORE_INGEST_WORKFLOW_CONTENT);
    const idTokenPermission = readIdTokenPermission(workflow, "ingest");
    const script = extractStepScript(
      workflow.jobs?.ingest?.steps,
      "Notify Lore to ingest",
    );
    const harness = await startLoreHarness({
      tokens: [TOKEN_ONE],
      ingestAnswers: [{ status: 200, body: { ok: true } }],
    });

    try {
      const outcome = await runStepScript(script, {
        LORE_CI_AUTH: "identity",
        LORE_INGEST_URL: harness.baseUrl,
        LORE_INGEST_TOKEN: "",
        ACTIONS_ID_TOKEN_REQUEST_URL: `${harness.baseUrl}/oidc?api-version=2.0`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "actions-req-token",
        FILES: '["specs/example.md"]',
      });

      expect({
        idTokenPermission,
        exitCode: outcome.exitCode,
        exchanges: harness.exchanges,
      }).toEqual({
        idTokenPermission: "write",
        exitCode: 0,
        exchanges: [
          {
            kind: "oidc",
            authHeader: "Bearer actions-req-token",
            audience: harness.baseUrl,
          },
          {
            kind: "ingest",
            authHeader: `Bearer ${TOKEN_ONE}`,
            audience: null,
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("lore-tests instruction tells authors to grant id-token write and contents read and not to read LORE_INGEST_TOKEN", () => {
    const forbidsIngestToken =
      /(?:do\s+not|don't|never|not\s+to|nor|without)\b[^.\n]*LORE_INGEST_TOKEN/i.test(
        LORE_TESTS_INSTRUCTION,
      );

    expect({
      hasIdTokenWrite: LORE_TESTS_INSTRUCTION.includes("id-token: write"),
      hasContentsRead: LORE_TESTS_INSTRUCTION.includes("contents: read"),
      readsSecret: LORE_TESTS_INSTRUCTION.includes("secrets.LORE_INGEST_TOKEN"),
      forbidsIngestToken,
    }).toEqual({
      hasIdTokenWrite: true,
      hasContentsRead: true,
      readsSecret: false,
      forbidsIngestToken: true,
    });
  });

  it("trace-impact workflow grants id-token write beside existing permissions and does not read LORE_INGEST_TOKEN", () => {
    const workflow = parseWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT);

    expect({
      permissions: workflow.permissions,
      mentionsIngestToken:
        TRACE_IMPACT_WORKFLOW_CONTENT.includes("LORE_INGEST_TOKEN"),
    }).toEqual({
      permissions: {
        "id-token": "write",
        contents: "read",
        checks: "write",
        "pull-requests": "write",
      },
      mentionsIngestToken: false,
    });
  });

  it("each Lore-calling step in trace-impact asks GitHub for an identity token with the install address as audience before calling Lore", async () => {
    const workflow = parseWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT);
    const steps = workflow.jobs?.impact?.steps;
    const baselineScript = extractStepScript(steps, "Read graph baseline");
    const queryScript = extractStepScript(steps, "Query Lore impact");
    const harness = await startLoreHarness({
      tokens: [TOKEN_ONE, TOKEN_TWO],
      baseAnswers: [{ status: 200, body: { graphCommit: "abc123" } }],
      impactAnswers: [
        {
          status: 200,
          body: {
            status: "clean",
            statements: [],
            orphaned: [],
            annotations: [],
            comment: "ok",
          },
        },
      ],
    });

    try {
      const baselineOutcome = await runTraceStep(
        baselineScript,
        harness.baseUrl,
      );
      const queryOutcome = await runTraceStep(queryScript, harness.baseUrl);

      expect({
        baselineExit: baselineOutcome.exitCode,
        graphOutput: baselineOutcome.githubOutput,
        queryExit: queryOutcome.exitCode,
        impactStatus: queryOutcome.impactReport?.status ?? null,
        exchanges: harness.exchanges,
      }).toEqual({
        baselineExit: 0,
        graphOutput: "graph_commit=abc123\n",
        queryExit: 0,
        impactStatus: "clean",
        exchanges: [
          {
            kind: "oidc",
            authHeader: "Bearer actions-req-token",
            audience: harness.baseUrl,
          },
          {
            kind: "impact-base",
            authHeader: `Bearer ${TOKEN_ONE}`,
            audience: null,
          },
          {
            kind: "oidc",
            authHeader: "Bearer actions-req-token",
            audience: harness.baseUrl,
          },
          {
            kind: "impact",
            authHeader: `Bearer ${TOKEN_TWO}`,
            audience: null,
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("a trace-impact step answered 401 requests a new identity token and sends the request once more", async () => {
    const workflow = parseWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT);
    const steps = workflow.jobs?.impact?.steps;
    const baselineScript = extractStepScript(steps, "Read graph baseline");
    const queryScript = extractStepScript(steps, "Query Lore impact");
    const harness = await startLoreHarness({
      tokens: [
        TOKEN_ONE,
        TOKEN_TWO,
        TOKEN_THREE,
        TOKEN_FOUR,
        TOKEN_FIVE,
        TOKEN_SIX,
      ],
      baseAnswers: [
        { status: 401, body: { error: "expired" } },
        { status: 200, body: { graphCommit: "retried-sha" } },
      ],
      impactAnswers: [
        { status: 401, body: { error: "expired" } },
        {
          status: 200,
          body: {
            status: "clean",
            statements: [],
            orphaned: [],
            annotations: [],
            comment: "ok",
          },
        },
        { status: 401, body: { error: "still unauthorized" } },
        { status: 401, body: { error: "still unauthorized" } },
        { status: 401, body: { error: "must not retry twice" } },
      ],
    });

    try {
      const baselineRetry = await runTraceStep(baselineScript, harness.baseUrl);
      const queryRetryOk = await runTraceStep(queryScript, harness.baseUrl);
      const queryRetryExhausted = await runTraceStep(
        queryScript,
        harness.baseUrl,
      );

      expect({
        baselineOutput: baselineRetry.githubOutput,
        queryRetryStatus: impactStatusOf(queryRetryOk),
        queryExhaustedStatus: impactStatusOf(queryRetryExhausted),
        exchanges: harness.exchanges,
      }).toEqual({
        baselineOutput: "graph_commit=retried-sha\n",
        queryRetryStatus: "clean",
        queryExhaustedStatus: "unavailable",
        exchanges: [
          {
            kind: "oidc",
            authHeader: "Bearer actions-req-token",
            audience: harness.baseUrl,
          },
          {
            kind: "impact-base",
            authHeader: `Bearer ${TOKEN_ONE}`,
            audience: null,
          },
          {
            kind: "oidc",
            authHeader: "Bearer actions-req-token",
            audience: harness.baseUrl,
          },
          {
            kind: "impact-base",
            authHeader: `Bearer ${TOKEN_TWO}`,
            audience: null,
          },
          {
            kind: "oidc",
            authHeader: "Bearer actions-req-token",
            audience: harness.baseUrl,
          },
          {
            kind: "impact",
            authHeader: `Bearer ${TOKEN_THREE}`,
            audience: null,
          },
          {
            kind: "oidc",
            authHeader: "Bearer actions-req-token",
            audience: harness.baseUrl,
          },
          {
            kind: "impact",
            authHeader: `Bearer ${TOKEN_FOUR}`,
            audience: null,
          },
          {
            kind: "oidc",
            authHeader: "Bearer actions-req-token",
            audience: harness.baseUrl,
          },
          {
            kind: "impact",
            authHeader: `Bearer ${TOKEN_FIVE}`,
            audience: null,
          },
          {
            kind: "oidc",
            authHeader: "Bearer actions-req-token",
            audience: harness.baseUrl,
          },
          {
            kind: "impact",
            authHeader: `Bearer ${TOKEN_SIX}`,
            audience: null,
          },
        ],
      });
    } finally {
      await harness.close();
    }
  });

  it("installed workflows pass vars.LORE_CI_AUTH to each step that calls Lore", () => {
    const ingestWorkflow = parseWorkflow(LORE_INGEST_WORKFLOW_CONTENT);
    const traceImpactWorkflow = parseWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT);

    expect({
      notifyIngest: stepEnvValue(
        ingestWorkflow,
        "ingest",
        "Notify Lore to ingest",
        "LORE_CI_AUTH",
      ),
      projectGraph: stepEnvValue(
        ingestWorkflow,
        "graph",
        "Project specs and ADRs into the graph",
        "LORE_CI_AUTH",
      ),
      readBaseline: stepEnvValue(
        traceImpactWorkflow,
        "impact",
        "Read graph baseline",
        "LORE_CI_AUTH",
      ),
      queryImpact: stepEnvValue(
        traceImpactWorkflow,
        "impact",
        "Query Lore impact",
        "LORE_CI_AUTH",
      ),
    }).toEqual({
      notifyIngest: "${{ vars.LORE_CI_AUTH }}",
      projectGraph: "${{ vars.LORE_CI_AUTH }}",
      readBaseline: "${{ vars.LORE_CI_AUTH }}",
      queryImpact: "${{ vars.LORE_CI_AUTH }}",
    });
  });

  it("ingest step refuses to post when GitHub's identity-token endpoint errors", async () => {
    const script = extractStepScript(
      parseWorkflow(LORE_INGEST_WORKFLOW_CONTENT).jobs?.ingest?.steps,
      "Notify Lore to ingest",
    );
    const harness = await startLoreHarness({
      tokens: [],
      oidcAnswers: [{ status: 500, body: { error: "boom" } }],
    });

    try {
      const outcome = await runStepScript(script, {
        LORE_CI_AUTH: "identity",
        LORE_INGEST_URL: harness.baseUrl,
        LORE_INGEST_TOKEN: "",
        ACTIONS_ID_TOKEN_REQUEST_URL: `${harness.baseUrl}/oidc?api-version=2.0`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "actions-req-token",
        FILES: '["specs/example.md"]',
      });

      expect({
        failed: outcome.exitCode !== 0,
        loreCalls: harness.exchanges.filter((ex) => ex.kind !== "oidc"),
      }).toEqual({ failed: true, loreCalls: [] });
    } finally {
      await harness.close();
    }
  });

  it("ingest step refuses to post when GitHub's identity-token answer holds no token", async () => {
    const script = extractStepScript(
      parseWorkflow(LORE_INGEST_WORKFLOW_CONTENT).jobs?.ingest?.steps,
      "Notify Lore to ingest",
    );
    const harness = await startLoreHarness({
      tokens: [],
      oidcAnswers: [{ status: 200, body: { detail: "x" } }],
    });

    try {
      const outcome = await runStepScript(script, {
        LORE_CI_AUTH: "identity",
        LORE_INGEST_URL: harness.baseUrl,
        LORE_INGEST_TOKEN: "",
        ACTIONS_ID_TOKEN_REQUEST_URL: `${harness.baseUrl}/oidc?api-version=2.0`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "actions-req-token",
        FILES: '["specs/example.md"]',
      });

      expect({
        failed: outcome.exitCode !== 0,
        loreCalls: harness.exchanges.filter((ex) => ex.kind !== "oidc"),
      }).toEqual({ failed: true, loreCalls: [] });
    } finally {
      await harness.close();
    }
  });

  it("ingest step refuses to post when the run has no identity-token request URL", async () => {
    const script = extractStepScript(
      parseWorkflow(LORE_INGEST_WORKFLOW_CONTENT).jobs?.ingest?.steps,
      "Notify Lore to ingest",
    );
    const harness = await startLoreHarness({ tokens: [TOKEN_ONE] });

    try {
      const outcome = await runStepScript(script, {
        LORE_CI_AUTH: "identity",
        LORE_INGEST_URL: harness.baseUrl,
        LORE_INGEST_TOKEN: "",
        FILES: '["specs/example.md"]',
      });

      expect({
        failed: outcome.exitCode !== 0,
        exchanges: harness.exchanges,
      }).toEqual({ failed: true, exchanges: [] });
    } finally {
      await harness.close();
    }
  });

  it("no trace-impact step puts the identity token on a curl command line", async () => {
    const steps = parseWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT).jobs?.impact
      ?.steps;
    const harness = await startLoreHarness({
      tokens: [TOKEN_ONE, TOKEN_TWO],
      baseAnswers: [{ status: 200, body: { graphCommit: "abc123" } }],
      impactAnswers: [{ status: 200, body: { status: "clean" } }],
    });

    try {
      const baseline = await runTraceStep(
        extractStepScript(steps, "Read graph baseline"),
        harness.baseUrl,
      );
      const query = await runTraceStep(
        extractStepScript(steps, "Query Lore impact"),
        harness.baseUrl,
      );
      const curlArgs = baseline.curlArgs + query.curlArgs;
      const argLines = curlArgs.split("\n");

      expect({
        tokensOnCommandLine: [TOKEN_ONE, TOKEN_TWO].filter((token) =>
          curlArgs.includes(token),
        ),
        headersReadFromFile: argLines.filter(
          (arg, at) => arg.startsWith("@") && argLines[at - 1] === "-H",
        ).length,
        loreAuth: harness.exchanges
          .filter((ex) => ex.kind !== "oidc")
          .map((ex) => ex.authHeader),
      }).toEqual({
        tokensOnCommandLine: [],
        headersReadFromFile: 2,
        loreAuth: [`Bearer ${TOKEN_ONE}`, `Bearer ${TOKEN_TWO}`],
      });
    } finally {
      await harness.close();
    }
  });

  it("trace-impact query reports unavailable, sending no token, when GitHub's identity-token endpoint errors", async () => {
    const queryScript = extractStepScript(
      parseWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT).jobs?.impact?.steps,
      "Query Lore impact",
    );
    const harness = await startLoreHarness({
      tokens: [],
      oidcAnswers: [
        { status: 500, body: { error: "boom" } },
        { status: 500, body: { error: "boom" } },
      ],
      impactAnswers: [
        { status: 401, body: { error: "no token" } },
        { status: 401, body: { error: "no token" } },
      ],
    });

    try {
      const outcome = await runTraceStep(queryScript, harness.baseUrl);

      expect({
        status: impactStatusOf(outcome),
        impactAuth: harness.exchanges
          .filter((ex) => ex.kind === "impact")
          .map((ex) => ex.authHeader?.trim()),
      }).toEqual({
        status: "unavailable",
        impactAuth: ["Bearer", "Bearer"],
      });
    } finally {
      await harness.close();
    }
  });
});

function readIdTokenPermission(
  workflow: ParsedWorkflow,
  jobName: string,
): string | undefined {
  const jobPermissions = workflow.jobs?.[jobName]?.permissions;
  const workflowPermissions = workflow.permissions;

  return jobPermissions?.["id-token"] ?? workflowPermissions?.["id-token"];
}

function impactStatusOf(outcome: {
  impactReport: { status?: string } | null;
}): string | null {
  return outcome.impactReport?.status ?? null;
}

function parseWorkflow(content: string): ParsedWorkflow {
  const parsed = parse(content) as ParsedWorkflow | null;

  enforceTrue(parsed !== null, Error, "workflow did not parse as an object");

  return parsed;
}

function extractStepScript(
  steps: WorkflowStep[] | undefined,
  stepName: string,
): string {
  const step = steps?.find((candidate) => candidate.name === stepName);

  enforceTrue(
    typeof step?.run === "string",
    Error,
    `step ${stepName} has no run block`,
  );

  return step.run
    .replaceAll("${{ github.repository }}", "re-cinq/example")
    .replaceAll("${{ github.sha }}", "f".repeat(40));
}

function stepEnvValue(
  workflow: ParsedWorkflow,
  jobName: string,
  stepName: string,
  envKey: string,
): string | undefined {
  const job = workflow.jobs?.[jobName];
  const step = job?.steps?.find((candidate) => candidate.name === stepName);

  return [step?.env, job?.env, workflow.env]
    .map((envMap) => envMap?.[envKey])
    .find((envVal) => envVal !== undefined);
}

async function runTraceStep(script: string, baseUrl: string) {
  const workDir = mkdtempSync(join(tmpdir(), "lore-trace-step-"));
  const curlArgsPath = join(workDir, "curl-args.txt");
  const binDir = join(workDir, "bin");
  const realPath = process.env.PATH ?? "";

  installRecordingCurl(binDir);
  writeFileSync(curlArgsPath, "");

  const outputPath = join(workDir, "github-output.txt");

  writeFileSync(outputPath, "");
  writeFileSync(
    join(workDir, "impact-diff.json"),
    JSON.stringify({ files: [], docs: [] }),
  );

  try {
    const outcome = await runStepScriptInDir(workDir, script, {
      LORE_CI_AUTH: "identity",
      LORE_INGEST_URL: baseUrl,
      ACTIONS_ID_TOKEN_REQUEST_URL: `${baseUrl}/oidc?api-version=2.0`,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "actions-req-token",
      GITHUB_OUTPUT: outputPath,
      COMMIT: "f".repeat(40),
      GRAPH_COMMIT: "abc123",
      PATH: `${binDir}:${realPath}`,
      REAL_PATH: realPath,
      CURL_ARGS_FILE: curlArgsPath,
    });
    const githubOutput = readFileSync(outputPath, "utf8");
    const impactReport = readJsonIfPresent(join(workDir, "impact.json"));
    const curlArgs = readFileSync(curlArgsPath, "utf8");

    return { ...outcome, githubOutput, impactReport, curlArgs };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function installRecordingCurl(binDir: string): void {
  const curlPath = join(binDir, "curl");

  mkdirSync(binDir);
  writeFileSync(
    curlPath,
    '#!/bin/sh\nprintf \'%s\\n\' "$@" >> "$CURL_ARGS_FILE"\nPATH="$REAL_PATH" exec curl "$@"\n',
  );
  chmodSync(curlPath, 0o755);
}

async function runStepScript(script: string, extraEnv: Record<string, string>) {
  const workDir = mkdtempSync(join(tmpdir(), "lore-ingest-step-"));

  try {
    return await runStepScriptInDir(workDir, script, extraEnv);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function runStepScriptInDir(
  workDir: string,
  script: string,
  extraEnv: Record<string, string>,
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  const scriptPath = join(workDir, "step.sh");

  writeFileSync(scriptPath, script);

  return new Promise((resolve, reject) => {
    const child = spawn("bash", ["-e", scriptPath], {
      cwd: workDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH ?? "",
        TMPDIR: workDir,
        ...extraEnv,
      },
    });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (exitCode) => {
      resolve({ exitCode, stdout, stderr });
    });
  });
}

function readJsonIfPresent(path: string): { status?: string } | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as { status?: string };
  } catch {
    return null;
  }
}

interface HarnessState {
  exchanges: RecordedExchange[];
  tokens: string[];
  ingestAnswers: RouteAnswer[];
  baseAnswers: RouteAnswer[];
  impactAnswers: RouteAnswer[];
  oidcAnswers: RouteAnswer[];
}

async function startLoreHarness(config: {
  tokens: string[];
  oidcAnswers?: RouteAnswer[];
  ingestAnswers?: RouteAnswer[];
  baseAnswers?: RouteAnswer[];
  impactAnswers?: RouteAnswer[];
}) {
  const state: HarnessState = {
    exchanges: [],
    tokens: [...config.tokens],
    ingestAnswers: [...(config.ingestAnswers ?? [])],
    baseAnswers: [...(config.baseAnswers ?? [])],
    impactAnswers: [...(config.impactAnswers ?? [])],
    oidcAnswers: [...(config.oidcAnswers ?? [])],
  };

  const server = createServer((httpRequest, httpResponse) => {
    handleHarnessRequest(httpRequest, httpResponse, state);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address();

  enforceTrue(
    address !== null && typeof address === "object",
    Error,
    "failed to bind local harness server",
  );

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    exchanges: state.exchanges,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);

            return;
          }
          resolve();
        });
      }),
  };
}

function handleHarnessRequest(
  httpRequest: IncomingMessage,
  httpResponse: ServerResponse,
  state: HarnessState,
): void {
  const parsedUrl = new URL(httpRequest.url ?? "/", "http://127.0.0.1");
  const authHeader = httpRequest.headers.authorization;
  const answer = resolveHarnessAnswer(state, parsedUrl, authHeader);

  sendJson(httpResponse, answer.status, answer.body);
}

function resolveHarnessAnswer(
  state: HarnessState,
  parsedUrl: URL,
  authHeader: string | undefined,
): RouteAnswer {
  if (parsedUrl.pathname !== "/oidc") {
    return resolveLoreRouteAnswer(state, parsedUrl.pathname, authHeader);
  }

  state.exchanges.push({
    kind: "oidc",
    authHeader,
    audience: parsedUrl.searchParams.get("audience"),
  });

  return (
    state.oidcAnswers.shift() ?? {
      status: 200,
      body: { value: state.tokens.shift() ?? TOKEN_ONE },
    }
  );
}

function resolveLoreRouteAnswer(
  state: HarnessState,
  pathname: string,
  authHeader: string | undefined,
): RouteAnswer {
  const routeTable: Record<
    string,
    {
      kind: RecordedExchange["kind"];
      queue: RouteAnswer[];
      fallback: unknown;
    }
  > = {
    "/api/ingest": {
      kind: "ingest",
      queue: state.ingestAnswers,
      fallback: { ok: true },
    },
    "/api/repos/re-cinq/example/impact/base": {
      kind: "impact-base",
      queue: state.baseAnswers,
      fallback: { graphCommit: "" },
    },
    "/api/repos/re-cinq/example/impact": {
      kind: "impact",
      queue: state.impactAnswers,
      fallback: {},
    },
  };
  const route = routeTable[pathname];

  if (!route) {
    return { status: 404, body: { error: "not found" } };
  }

  state.exchanges.push({ kind: route.kind, authHeader, audience: null });

  return route.queue.shift() ?? { status: 200, body: route.fallback };
}

function sendJson(
  httpResponse: ServerResponse,
  status: number,
  body: unknown,
): void {
  httpResponse.statusCode = status;
  httpResponse.setHeader("Content-Type", "application/json");
  httpResponse.end(JSON.stringify(body));
}
