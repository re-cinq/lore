import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  generateKeyPairSync,
  sign as cryptoSign,
  type KeyObject,
} from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { startHttpGatewayFromEnv } from "./http-transport.js";

const BASE_NOW_MS = Date.parse("2026-11-26T00:00:00.000Z");
const BASE_NOW_SEC = Math.floor(BASE_NOW_MS / 1000);
const TEST_TIMEOUT_MS = 5000;
const STATIC_AUTH_TOKEN = "legacy-static-auth-token";
const VALID_RUN_UUID = "3f2b8c1e-5a4d-4c6b-9e7f-0a1b2c3d4e5f";
const STATIC_LOG_PREFIX = "[lore] static lore-mcp-auth use ";
const FLOOR_KEY = generateKeyPairSync("ed25519");
const FLOOR_JWK = {
  ...FLOOR_KEY.publicKey.export({ format: "jwk" }),
  kid: "floor-k1",
};

interface FloorHarness {
  baseUrl: string;
  close: () => Promise<void>;
}

interface LoreApiCall {
  method: string;
  path: string;
  authorization: string | undefined;
}

interface LoreApiHarness {
  baseUrl: string;
  calls: LoreApiCall[];
  close: () => Promise<void>;
}

interface StaticAuthMetricCounts {
  named: number;
  none: number;
  otherRunLabels: string[];
}

interface CapturedOutput {
  stdoutLines: string[];
  allOutput: string;
}

describe("Static lore-mcp-auth usage logging and metrics (FR-044)", () => {
  let floor: FloorHarness;
  let loreApi: LoreApiHarness;
  let gateway: Server;
  let gatewayBaseUrl: string;
  let metricsPort: number;

  beforeAll(async () => {
    floor = await startFloorServer();
    loreApi = await startLoreApiServer();
    metricsPort = await findFreePort();
    process.env.LORE_API_URL = loreApi.baseUrl;
    process.env.LORE_INGEST_TOKEN = "static-ingest-token";
    const gatewayPort = await findFreePort();

    gateway = startHttpGatewayFromEnv({
      ...process.env,
      LORE_MCP_PORT: String(gatewayPort),
      LORE_METRICS_PORT: String(metricsPort),
      LORE_MCP_SERVER_MODE: "agent",
      LORE_MCP_AUTH_TOKEN: STATIC_AUTH_TOKEN,
      LORE_API_URL: loreApi.baseUrl,
      LORE_INGEST_TOKEN: "static-ingest-token",
      FLOOR_API_URL: floor.baseUrl,
    });
    await waitForListening(gateway);
    await waitForMetricsEndpoint(metricsPort);
    gatewayBaseUrl = `http://127.0.0.1:${gatewayPort}`;
  });

  afterAll(async () => {
    delete process.env.LORE_API_URL;
    delete process.env.LORE_INGEST_TOKEN;
    await closeHttpServer(gateway);
    await loreApi.close();
    await floor.close();
  });

  beforeEach(() => {
    vi.useFakeTimers({ now: BASE_NOW_MS, toFake: ["Date"] });
    loreApi.calls.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("records each static-token request in agent mode to stdout and lore_mcp_static_auth_uses_total with named or none run id, without leaking invalid header values or the static token", async () => {
    const before = await readStaticAuthMetrics(metricsPort);
    const { value: responses, output } = await withCapturedStdout(async () => [
      await postMcpInitialize(gatewayBaseUrl, {
        authorization: `Bearer ${STATIC_AUTH_TOKEN}`,
        runId: VALID_RUN_UUID,
      }),
      await postMcpInitialize(gatewayBaseUrl, {
        authorization: `Bearer ${STATIC_AUTH_TOKEN}`,
      }),
      await postMcpInitialize(gatewayBaseUrl, {
        authorization: `Bearer ${STATIC_AUTH_TOKEN}`,
        runId: "not-a-uuid",
      }),
    ]);
    const after = await readStaticAuthMetrics(metricsPort);

    expect({
      statuses: responses.map((res) => res.status),
      staticLogLines: staticAuthLogLines(output.stdoutLines),
      counterDelta: {
        named: after.named - before.named,
        none: after.none - before.none,
      },
      otherRunLabels: after.otherRunLabels,
      leakedInvalidValue: output.allOutput.includes("not-a-uuid"),
      leakedToken: output.allOutput.includes(STATIC_AUTH_TOKEN),
      loreApiDataCalls: loreApiDataCalls(loreApi),
    }).toEqual({
      statuses: [200, 200, 200],
      staticLogLines: [
        `${STATIC_LOG_PREFIX}run=${VALID_RUN_UUID}`,
        `${STATIC_LOG_PREFIX}run=none`,
        `${STATIC_LOG_PREFIX}run=none`,
      ],
      counterDelta: { named: 1, none: 2 },
      otherRunLabels: [],
      leakedInvalidValue: false,
      leakedToken: false,
      loreApiDataCalls: [],
    });
  });

  it("records only static-token requests and writes nothing to stdout or lore_mcp_static_auth_uses_total for gateway-token requests or 401 refusals", async () => {
    const before = await readStaticAuthMetrics(metricsPort);
    const gatewayToken = signGatewayJwt(baseClaims(floor.baseUrl, "visit-1"));
    const { value: responses, output } = await withCapturedStdout(async () => [
      await postMcpInitialize(gatewayBaseUrl, {
        authorization: `Bearer ${STATIC_AUTH_TOKEN}`,
        runId: VALID_RUN_UUID,
      }),
      await postMcpInitialize(gatewayBaseUrl, {
        authorization: `Bearer ${gatewayToken}`,
        runId: VALID_RUN_UUID,
      }),
      await postMcpInitialize(gatewayBaseUrl, {
        runId: VALID_RUN_UUID,
      }),
      await postMcpInitialize(gatewayBaseUrl, {
        authorization: "Bearer wrong-static-token",
        runId: VALID_RUN_UUID,
      }),
    ]);
    const after = await readStaticAuthMetrics(metricsPort);

    expect({
      statuses: responses.map((res) => res.status),
      staticLogLines: staticAuthLogLines(output.stdoutLines),
      counterDelta: {
        named: after.named - before.named,
        none: after.none - before.none,
      },
      loreApiDataCalls: loreApiDataCalls(loreApi),
    }).toEqual({
      statuses: [200, 200, 401, 401],
      staticLogLines: [`${STATIC_LOG_PREFIX}run=${VALID_RUN_UUID}`],
      counterDelta: { named: 1, none: 0 },
      loreApiDataCalls: [],
    });
  });

  it("serves static-token requests with the same answer when stdout recording throws", async () => {
    const throwingResult =
      await runStaticSessionWithThrowingLog(gatewayBaseUrl);
    const before = await readStaticAuthMetrics(metricsPort);
    const { value: normalResult, output } = await withCapturedStdout(() =>
      runStaticSearchSession(gatewayBaseUrl),
    );
    const after = await readStaticAuthMetrics(metricsPort);

    expect({
      initStatusWhileThrowing: throwingResult.initStatus,
      matchesNormalAnswer: throwingResult.toolText === normalResult.toolText,
      toolTextContainsPassage: throwingResult.toolText.includes("auth passage"),
      normalInitStatus: normalResult.initStatus,
      normalLogLines: staticAuthLogLines(output.stdoutLines),
      normalNamedDelta: after.named - before.named,
    }).toEqual({
      initStatusWhileThrowing: 200,
      matchesNormalAnswer: true,
      toolTextContainsPassage: true,
      normalInitStatus: 200,
      normalLogLines: [
        `${STATIC_LOG_PREFIX}run=${VALID_RUN_UUID}`,
        `${STATIC_LOG_PREFIX}run=${VALID_RUN_UUID}`,
      ],
      normalNamedDelta: 2,
    });
  });
});

async function runStaticSessionWithThrowingLog(
  gatewayBaseUrl: string,
): Promise<{ initStatus: number; toolText: string }> {
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {
    throw new Error("stdout unavailable");
  });
  const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => {
    throw new Error("stdout unavailable");
  });

  try {
    return await runStaticSearchSession(gatewayBaseUrl);
  } finally {
    stdoutSpy.mockRestore();
    logSpy.mockRestore();
  }
}

async function runStaticSearchSession(
  gatewayBaseUrl: string,
): Promise<{ initStatus: number; toolText: string }> {
  const init = await postMcpInitialize(gatewayBaseUrl, {
    authorization: `Bearer ${STATIC_AUTH_TOKEN}`,
    runId: VALID_RUN_UUID,
  });
  const sessionId = init.sessionId ?? "";

  enforceTrue(
    Boolean(sessionId),
    Error,
    `Expected session id, got ${init.status}: ${init.bodyText}`,
  );
  const toolText = await callSearchTool(gatewayBaseUrl, sessionId);

  return { initStatus: init.status, toolText };
}

async function withCapturedStdout<T>(
  run: () => Promise<T>,
): Promise<{ value: T; output: CapturedOutput }> {
  const stdoutLines: string[] = [];
  const logSpy = vi
    .spyOn(console, "log")
    .mockImplementation((...args: unknown[]) => {
      stdoutLines.push(args.join(" "));
    });
  const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    for (const line of splitNonEmptyLines(String(chunk))) {
      stdoutLines.push(line);
    }

    return true;
  }) as typeof process.stdout.write);
  const otherLines: string[] = [];
  const errorSpy = captureConsoleMethod("error", otherLines);
  const warnSpy = captureConsoleMethod("warn", otherLines);
  const infoSpy = captureConsoleMethod("info", otherLines);

  try {
    const value = await run();
    const allOutput = [...stdoutLines, ...otherLines].join("\n");

    return { value, output: { stdoutLines, allOutput } };
  } finally {
    infoSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
    stdoutSpy.mockRestore();
    logSpy.mockRestore();
  }
}

function captureConsoleMethod(
  method: "error" | "warn" | "info",
  lines: string[],
) {
  return vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
    lines.push(args.join(" "));
  });
}

function splitNonEmptyLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function staticAuthLogLines(lines: string[]): string[] {
  return lines.filter((line) => line.startsWith(STATIC_LOG_PREFIX));
}

function loreApiDataCalls(loreApi: LoreApiHarness): LoreApiCall[] {
  return loreApi.calls.filter((call) => call.path !== "/api/service-versions");
}

async function readStaticAuthMetrics(
  port: number,
): Promise<StaticAuthMetricCounts> {
  const res = await fetch(`http://127.0.0.1:${port}/metrics`, {
    signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
  });

  enforceTrue(res.ok, Error, `metrics scrape failed: ${res.status}`);
  const body = await res.text();

  return parseStaticAuthMetrics(body);
}

function parseStaticAuthMetrics(body: string): StaticAuthMetricCounts {
  const counts: StaticAuthMetricCounts = {
    named: 0,
    none: 0,
    otherRunLabels: [],
  };

  for (const line of body.split("\n")) {
    const sample = parseStaticAuthSample(line);

    if (sample) {
      recordStaticAuthSample(counts, sample);
    }
  }

  return counts;
}

function recordStaticAuthSample(
  counts: StaticAuthMetricCounts,
  sample: { run: string; value: number },
): void {
  if (sample.run === "named") {
    counts.named += sample.value;

    return;
  }

  if (sample.run === "none") {
    counts.none += sample.value;

    return;
  }
  counts.otherRunLabels.push(sample.run);
}

function parseStaticAuthSample(
  line: string,
): { run: string; value: number } | null {
  if (!line.startsWith("lore_mcp_static_auth_uses_total")) {
    return null;
  }
  const match =
    /^lore_mcp_static_auth_uses_total(?:\{([^}]*)\})?\s+([0-9.eE+-]+)/.exec(
      line,
    );

  if (!match) {
    return null;
  }
  const labels = parseLabels(match[1] ?? "");

  return { run: labels.run ?? "<missing>", value: Number(match[2]) };
}

function parseLabels(rawLabels: string): Record<string, string> {
  const labels: Record<string, string> = {};

  for (const match of rawLabels.matchAll(
    /([a-zA-Z_][a-zA-Z0-9_]*)="([^"]*)"/g,
  )) {
    labels[match[1]] = match[2];
  }

  return labels;
}

async function postMcpInitialize(
  gatewayBaseUrl: string,
  options: { authorization?: string; runId?: string },
): Promise<{ status: number; sessionId: string | null; bodyText: string }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };

  if (options.authorization !== undefined) {
    headers.Authorization = options.authorization;
  }

  if (options.runId !== undefined) {
    headers["X-Lore-Run-Id"] = options.runId;
  }
  const res = await fetch(`${gatewayBaseUrl}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "initialize",
      id: 1,
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "acceptance-test", version: "1.0.0" },
      },
    }),
    signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
  });

  return {
    status: res.status,
    sessionId: res.headers.get("mcp-session-id"),
    bodyText: await res.text(),
  };
}

async function callSearchTool(
  gatewayBaseUrl: string,
  sessionId: string,
): Promise<string> {
  const res = await fetch(`${gatewayBaseUrl}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${STATIC_AUTH_TOKEN}`,
      "X-Lore-Run-Id": VALID_RUN_UUID,
      "mcp-session-id": sessionId,
      "mcp-protocol-version": "2025-03-26",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "tools/call",
      id: 2,
      params: {
        name: "lore_search_context",
        arguments: { query: "static auth", repo: "re-cinq/lore" },
      },
    }),
    signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
  });

  return extractToolText(await res.json());
}

function extractToolText(body: unknown): string {
  const parsed = body as {
    result?: { content?: Array<{ text?: string }> };
    error?: { message?: string };
  };

  return (
    firstTextContent(parsed.result) ??
    parsed.error?.message ??
    JSON.stringify(body)
  );
}

function firstTextContent(
  result: { content?: Array<{ text?: string }> } | undefined,
): string | undefined {
  return result?.content?.[0]?.text;
}

function baseClaims(floorApiUrl: string, sub: string): Record<string, unknown> {
  return {
    sub,
    run: "run-123",
    repo: "github.com/re-cinq/lore",
    scope: "context:read context:write",
    iat: BASE_NOW_SEC,
    exp: BASE_NOW_SEC + 3600,
    iss: floorApiUrl,
    aud: "lore",
  };
}

function signGatewayJwt(
  claims: Record<string, unknown>,
  privateKey: KeyObject = FLOOR_KEY.privateKey,
  kid = FLOOR_JWK.kid,
): string {
  const header = encodeSegment({ alg: "EdDSA", typ: "JWT", kid });
  const payload = encodeSegment(claims);
  const input = `${header}.${payload}`;
  const signature = cryptoSign(null, Buffer.from(input), privateKey);

  return `${input}.${signature.toString("base64url")}`;
}

function encodeSegment(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

async function waitForMetricsEndpoint(port: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const ok = await tryMetricsScrape(port);

    if (ok) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error(`Metrics endpoint on :${port} did not become ready`);
}

async function tryMetricsScrape(port: number): Promise<boolean> {
  return fetch(`http://127.0.0.1:${port}/metrics`, {
    signal: AbortSignal.timeout(500),
  })
    .then((res) => res.ok)
    .catch(() => false);
}

async function startFloorServer(): Promise<FloorHarness> {
  const server = createServer((req, res) => {
    if (req.url === "/.well-known/jwks.json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ keys: [FLOOR_JWK] }));

      return;
    }

    res.writeHead(404).end();
  });

  await listenOnEphemeralPort(server);
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => closeHttpServer(server),
  };
}

async function startLoreApiServer(): Promise<LoreApiHarness> {
  const calls: LoreApiCall[] = [];
  const server = createServer(async (req, res) => {
    await drainBody(req);
    const path = req.url ?? "/";

    calls.push({
      method: req.method ?? "GET",
      path,
      authorization: req.headers.authorization,
    });
    res.writeHead(200, { "Content-Type": "application/json" });

    if (path.startsWith("/api/search-context")) {
      res.end(
        JSON.stringify({
          results: [{ content: "auth passage", score: 0.9 }],
          notes: [],
        }),
      );

      return;
    }

    res.end(JSON.stringify({ ok: true }));
  });

  await listenOnEphemeralPort(server);
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    calls,
    close: () => closeHttpServer(server),
  };
}

function drainBody(req: IncomingMessage): Promise<void> {
  return new Promise((resolve) => {
    req.resume();
    req.on("end", resolve);
  });
}

function listenOnEphemeralPort(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
}

function waitForListening(server: Server): Promise<void> {
  if (server.listening) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    server.once("listening", () => resolve());
  });
}

async function findFreePort(): Promise<number> {
  const probe = createServer();

  await listenOnEphemeralPort(probe);
  const { port } = probe.address() as AddressInfo;

  await closeHttpServer(probe);

  return port;
}

function closeHttpServer(server: Server | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (!server) {
      resolve();

      return;
    }
    server.close(() => resolve());
  });
}
