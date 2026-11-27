import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  createHmac,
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
const FLOOR_KEY = generateKeyPairSync("ed25519");
const ROGUE_KEY = generateKeyPairSync("ed25519");
const FLOOR_JWK = {
  ...FLOOR_KEY.publicKey.export({ format: "jwk" }),
  kid: "floor-k1",
};

interface FloorHarness {
  baseUrl: string;
  paths: string[];
  setMode: (mode: "unavailable" | "ok") => void;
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
  setMode: (mode: "ok" | "visit_ended") => void;
  close: () => Promise<void>;
}

interface ToolCallRequest {
  gatewayBaseUrl: string;
  sessionId: string;
  token: string;
  name: string;
  args: Record<string, unknown>;
}

describe("MCP gateway EdDSA token verification and bearer forwarding", () => {
  let floor: FloorHarness;
  let loreApi: LoreApiHarness;
  let gateway: Server;
  let gatewayBaseUrl: string;

  beforeAll(async () => {
    floor = await startFloorServer();
    loreApi = await startLoreApiServer();
    const gatewayPort = await findFreePort();
    const metricsPort = await findFreePort();

    process.env.LORE_API_URL = loreApi.baseUrl;
    process.env.LORE_INGEST_TOKEN = "static-ingest-token";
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
    floor.paths.length = 0;
    loreApi.calls.length = 0;
    loreApi.setMode("ok");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    process.env.LORE_API_URL = loreApi.baseUrl;
    process.env.LORE_INGEST_TOKEN = "static-ingest-token";
  });

  it("verifies EdDSA gateway tokens in agent mode against FLOOR_API_URL without querying the floor for visit state, refusing failures with 401 and the fixed reason", async () => {
    const validToken = signGatewayJwt(baseClaims(floor.baseUrl, "visit-1"));
    const outcome = await runTokenVerificationChecks(
      gatewayBaseUrl,
      floor,
      validToken,
    );

    expect({
      coldUnavailableStatus: outcome.coldUnavailable.status,
      coldUnavailableHasReason:
        outcome.coldUnavailable.bodyText.includes("keys_unavailable"),
      acceptedStatus: outcome.accepted.status,
      acceptedHasSession: Boolean(outcome.accepted.sessionId),
      refusals: summarizeRefusals(outcome.refusals),
    }).toEqual({
      coldUnavailableStatus: 401,
      coldUnavailableHasReason: true,
      acceptedStatus: 200,
      acceptedHasSession: true,
      refusals: {
        rogueSig: { status: 401, hasReason: true },
        nonEdDsa: { status: 401, hasReason: true },
        wrongIssuer: { status: 401, hasReason: true },
        wrongAudience: { status: 401, hasReason: true },
        expired: { status: 401, hasReason: true },
        missingSub: { status: 401, hasReason: true },
        emptyScope: { status: 401, hasReason: true },
      },
    });
    expect(
      floor.paths.filter((path) => path !== "/.well-known/jwks.json"),
    ).toEqual([]);
    expect(
      outcome.allTokens.filter((token) =>
        textLeaksToken(outcome.allLogs, token),
      ),
    ).toEqual([]);
  });

  it("forwards the caller's gateway token per request to lore-api across tool paths and returns lore-api's refusal to the caller", async () => {
    floor.setMode("ok");
    const tokenA = signGatewayJwt(baseClaims(floor.baseUrl, "visit-a"));
    const tokenB = signGatewayJwt(baseClaims(floor.baseUrl, "visit-b"));
    const sessionA = await openSession(gatewayBaseUrl, tokenA);
    const sessionB = await openSession(gatewayBaseUrl, tokenB);

    await runForwardedToolCalls(gatewayBaseUrl, {
      sessionA,
      sessionB,
      tokenA,
      tokenB,
    });
    delete process.env.LORE_INGEST_TOKEN;
    const withoutIngestToken = await callTool({
      gatewayBaseUrl,
      sessionId: sessionA,
      token: tokenA,
      name: "lore_search_context",
      args: { query: "no ingest token", repo: "re-cinq/lore" },
    });
    const forwardedAuthorizations = loreApi.calls
      .filter((call) => call.path !== "/api/service-versions")
      .map((call) => ({ path: call.path, auth: call.authorization }));

    expect({
      forwardedAuthorizations,
      withoutIngestTokenSucceeded: withoutIngestToken.includes("auth passage"),
    }).toEqual({
      forwardedAuthorizations: [
        {
          path: "/api/search-context?query=auth+flow&limit=8&repo=re-cinq%2Flore",
          auth: `Bearer ${tokenA}`,
        },
        { path: "/api/assembly-runs/run-123", auth: `Bearer ${tokenB}` },
        { path: "/api/assembly-runs/run-123/nodes", auth: `Bearer ${tokenB}` },
        { path: "/api/assembly-runs/run-123/dod", auth: `Bearer ${tokenB}` },
        { path: "/api/ingest", auth: `Bearer ${tokenA}` },
        {
          path: "/api/search-context?query=no+ingest+token&limit=8&repo=re-cinq%2Flore",
          auth: `Bearer ${tokenA}`,
        },
      ],
      withoutIngestTokenSucceeded: true,
    });
    loreApi.calls.length = 0;
    loreApi.setMode("visit_ended");
    const refusals = await runEndedVisitCalls(gatewayBaseUrl, sessionA, tokenA);

    expect(refusals).toEqual({
      refusedSearchHasReason: true,
      refusedRunHasReason: true,
      refusedIngestHasReason: true,
    });
    expect(loreApi.calls.map((call) => call.path)).toEqual([
      "/api/search-context?query=ended&limit=8&repo=re-cinq%2Flore",
      "/api/assembly-runs/run-123",
      "/api/ingest",
    ]);
  });

  it("refuses a caller with no bearer or a malformed one in agent mode with 401, before any lore-api call", async () => {
    floor.setMode("ok");
    const missing = await postMcpInitializeWithHeader(
      gatewayBaseUrl,
      undefined,
    );
    const results = await Promise.all(
      ["Bearer ", "Bearer not-a-jwt", "Bearer a.b.c", "Basic Zm9vOmJhcg=="].map(
        (header) => postMcpInitializeWithHeader(gatewayBaseUrl, header),
      ),
    );

    expect([missing, ...results].map((r) => r.status)).toEqual([
      401, 401, 401, 401, 401,
    ]);
    expect([missing, ...results].map((r) => r.sessionId)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(
      loreApi.calls.filter((call) => call.path !== "/api/service-versions"),
    ).toEqual([]);
  });

  it("refuses a tool call on an open session whose bearer is missing, forged or expired, and writes nothing to lore-api", async () => {
    floor.setMode("ok");
    const token = signGatewayJwt(baseClaims(floor.baseUrl, "visit-open"));
    const sessionId = await openSession(gatewayBaseUrl, token);
    const forged = signGatewayJwt(
      baseClaims(floor.baseUrl, "visit-open"),
      ROGUE_KEY.privateKey,
    );
    const expired = signGatewayJwt({
      ...baseClaims(floor.baseUrl, "visit-open"),
      exp: BASE_NOW_SEC - 31,
    });
    const statuses = await Promise.all(
      [undefined, `Bearer ${forged}`, `Bearer ${expired}`].map((header) =>
        postToolCallWithHeader(gatewayBaseUrl, sessionId, header, {
          name: "lore_ingest_files",
          args: { files: ["README.md"], repo: "re-cinq/lore" },
        }),
      ),
    );

    expect(statuses).toEqual([401, 401, 401]);
    expect(
      loreApi.calls.filter((call) => call.path !== "/api/service-versions"),
    ).toEqual([]);
  });

  it("forwards the bearer of the request, not the one that opened the session, when a caller reuses another's session id", async () => {
    floor.setMode("ok");
    const tokenA = signGatewayJwt(baseClaims(floor.baseUrl, "visit-owner"));
    const tokenB = signGatewayJwt(baseClaims(floor.baseUrl, "visit-other"));
    const sessionA = await openSession(gatewayBaseUrl, tokenA);

    await callTool({
      gatewayBaseUrl,
      sessionId: sessionA,
      token: tokenB,
      name: "lore_search_context",
      args: { query: "borrowed session", repo: "re-cinq/lore" },
    });

    expect(
      loreApi.calls
        .filter((call) => call.path !== "/api/service-versions")
        .map((call) => call.authorization),
    ).toEqual([`Bearer ${tokenB}`]);
  });

  it("accepts the static lore-mcp-auth token in agent mode beside gateway tokens without reading the floor's key set", async () => {
    floor.setMode("ok");
    const init = await postMcpInitialize(gatewayBaseUrl, STATIC_AUTH_TOKEN);

    expect({
      status: init.status,
      hasSession: Boolean(init.sessionId),
      floorPaths: floor.paths,
    }).toEqual({ status: 200, hasSession: true, floorPaths: [] });
  });

  it("accepts a gateway token beside a configured static token and forwards it to lore-api", async () => {
    floor.setMode("ok");
    const token = signGatewayJwt(baseClaims(floor.baseUrl, "visit-beside"));
    const init = await postMcpInitialize(gatewayBaseUrl, token);

    await callTool({
      gatewayBaseUrl,
      sessionId: init.sessionId ?? "",
      token,
      name: "lore_search_context",
      args: { query: "beside static", repo: "re-cinq/lore" },
    });

    expect({
      status: init.status,
      forwarded: forwardedAuthorizations(loreApi),
    }).toEqual({ status: 200, forwarded: [`Bearer ${token}`] });
  });

  it("serves a static-token caller on the gateway's own credential, never forwarding the static token to lore-api", async () => {
    floor.setMode("ok");
    const sessionId = await openSession(gatewayBaseUrl, STATIC_AUTH_TOKEN);

    await callTool({
      gatewayBaseUrl,
      sessionId,
      token: STATIC_AUTH_TOKEN,
      name: "lore_search_context",
      args: { query: "static caller", repo: "re-cinq/lore" },
    });

    expect(forwardedAuthorizations(loreApi)).toEqual([
      "Bearer static-ingest-token",
    ]);
  });

  it("refuses a bearer that is neither the static token nor a gateway token with 401 and the verifier's reason", async () => {
    floor.setMode("ok");
    const refused = await postMcpInitialize(
      gatewayBaseUrl,
      "not-the-static-auth-token",
    );

    expect({
      status: refused.status,
      body: JSON.parse(refused.bodyText) as unknown,
    }).toEqual({
      status: 401,
      body: {
        jsonrpc: "2.0",
        error: { code: -32001, message: "signature" },
        id: null,
      },
    });
  });
});

function forwardedAuthorizations(
  loreApi: LoreApiHarness,
): Array<string | undefined> {
  return loreApi.calls
    .filter((call) => call.path !== "/api/service-versions")
    .map((call) => call.authorization);
}

async function postMcpInitializeWithHeader(
  gatewayBaseUrl: string,
  authorization: string | undefined,
): Promise<{ status: number; sessionId: string | null }> {
  const res = await fetch(`${gatewayBaseUrl}/mcp`, {
    method: "POST",
    headers: {
      ...(authorization === undefined ? {} : { Authorization: authorization }),
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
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

  await res.text();

  return { status: res.status, sessionId: res.headers.get("mcp-session-id") };
}

async function postToolCallWithHeader(
  gatewayBaseUrl: string,
  sessionId: string,
  authorization: string | undefined,
  tool: { name: string; args: Record<string, unknown> },
): Promise<number> {
  const res = await fetch(`${gatewayBaseUrl}/mcp`, {
    method: "POST",
    headers: {
      ...(authorization === undefined ? {} : { Authorization: authorization }),
      "mcp-session-id": sessionId,
      "mcp-protocol-version": "2025-03-26",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "tools/call",
      id: 3,
      params: { name: tool.name, arguments: tool.args },
    }),
    signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
  });

  await res.text();

  return res.status;
}

async function runTokenVerificationChecks(
  gatewayBaseUrl: string,
  floor: FloorHarness,
  validToken: string,
) {
  const { value, capturedLogs } = await withCapturedConsole(async () => {
    floor.setMode("unavailable");
    const coldUnavailable = await postMcpInitialize(gatewayBaseUrl, validToken);

    floor.setMode("ok");
    const accepted = await postMcpInitialize(gatewayBaseUrl, validToken);
    const badTokens = buildBadTokens(floor.baseUrl);
    const refusals = await collectRefusalResults(gatewayBaseUrl, badTokens);

    return { coldUnavailable, accepted, badTokens, refusals };
  });
  const allLogs = [
    capturedLogs,
    value.coldUnavailable.bodyText,
    ...Object.values(value.refusals).map((entry) => entry.bodyText),
  ].join("\n");

  return {
    coldUnavailable: value.coldUnavailable,
    accepted: value.accepted,
    refusals: value.refusals,
    allLogs,
    allTokens: [validToken, ...Object.values(value.badTokens)],
  };
}

async function withCapturedConsole<T>(
  run: () => Promise<T>,
): Promise<{ value: T; capturedLogs: string }> {
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const value = await run();
  const capturedLogs = [
    ...errorSpy.mock.calls.map((args) => args.join(" ")),
    ...logSpy.mock.calls.map((args) => args.join(" ")),
  ].join("\n");

  return { value, capturedLogs };
}

function buildBadTokens(floorApiUrl: string): Record<string, string> {
  return {
    rogueSig: signGatewayJwt(
      baseClaims(floorApiUrl, "visit-sig"),
      ROGUE_KEY.privateKey,
    ),
    nonEdDsa: signHs256Jwt(baseClaims(floorApiUrl, "visit-hs256")),
    wrongIssuer: signGatewayJwt({
      ...baseClaims(floorApiUrl, "visit-iss"),
      iss: "http://other-floor.internal:8080",
    }),
    wrongAudience: signGatewayJwt({
      ...baseClaims(floorApiUrl, "visit-aud"),
      aud: "other-service",
    }),
    expired: signGatewayJwt({
      ...baseClaims(floorApiUrl, "visit-exp"),
      exp: BASE_NOW_SEC - 31,
    }),
    missingSub: signGatewayJwt(
      omitClaim(baseClaims(floorApiUrl, "visit-sub"), "sub"),
    ),
    emptyScope: signGatewayJwt({
      ...baseClaims(floorApiUrl, "visit-scope"),
      scope: "   ",
    }),
  };
}

async function runForwardedToolCalls(
  gatewayBaseUrl: string,
  sessions: {
    sessionA: string;
    sessionB: string;
    tokenA: string;
    tokenB: string;
  },
): Promise<void> {
  await callTool({
    gatewayBaseUrl,
    sessionId: sessions.sessionA,
    token: sessions.tokenA,
    name: "lore_search_context",
    args: { query: "auth flow", repo: "re-cinq/lore" },
  });
  await callTool({
    gatewayBaseUrl,
    sessionId: sessions.sessionB,
    token: sessions.tokenB,
    name: "lore_get_run",
    args: { run_id: "run-123" },
  });
  await callTool({
    gatewayBaseUrl,
    sessionId: sessions.sessionA,
    token: sessions.tokenA,
    name: "lore_ingest_files",
    args: { files: ["README.md"], repo: "re-cinq/lore" },
  });
}

async function runEndedVisitCalls(
  gatewayBaseUrl: string,
  sessionId: string,
  token: string,
): Promise<{
  refusedSearchHasReason: boolean;
  refusedRunHasReason: boolean;
  refusedIngestHasReason: boolean;
}> {
  const refusedSearch = await callTool({
    gatewayBaseUrl,
    sessionId,
    token,
    name: "lore_search_context",
    args: { query: "ended", repo: "re-cinq/lore" },
  });
  const refusedRun = await callTool({
    gatewayBaseUrl,
    sessionId,
    token,
    name: "lore_get_run",
    args: { run_id: "run-123" },
  });
  const refusedIngest = await callTool({
    gatewayBaseUrl,
    sessionId,
    token,
    name: "lore_ingest_files",
    args: { files: ["README.md"], repo: "re-cinq/lore" },
  });

  return {
    refusedSearchHasReason: refusedSearch.includes("visit_ended"),
    refusedRunHasReason: refusedRun.includes("visit_ended"),
    refusedIngestHasReason: refusedIngest.includes("visit_ended"),
  };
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

function omitClaim(
  claims: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const copy = { ...claims };

  delete copy[key];

  return copy;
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

function signHs256Jwt(claims: Record<string, unknown>): string {
  const header = encodeSegment({
    alg: "HS256",
    typ: "JWT",
    kid: FLOOR_JWK.kid,
  });
  const payload = encodeSegment(claims);
  const input = `${header}.${payload}`;
  const signature = createHmac("sha256", "not-a-floor-secret")
    .update(input)
    .digest("base64url");

  return `${input}.${signature}`;
}

function encodeSegment(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

async function collectRefusalResults(
  gatewayBaseUrl: string,
  tokens: Record<string, string>,
): Promise<Record<string, { status: number; bodyText: string }>> {
  const entries = await Promise.all(
    Object.entries(tokens).map(async ([name, token]) => {
      const response = await postMcpInitialize(gatewayBaseUrl, token);

      return [name, { status: response.status, bodyText: response.bodyText }];
    }),
  );

  return Object.fromEntries(entries);
}

const EXPECTED_REASONS: Record<string, string> = {
  rogueSig: "signature",
  nonEdDsa: "signature",
  wrongIssuer: "issuer",
  wrongAudience: "audience",
  expired: "expired",
  missingSub: "claims",
  emptyScope: "claims",
};

function summarizeRefusals(
  results: Record<string, { status: number; bodyText: string }>,
): Record<string, { status: number; hasReason: boolean }> {
  return Object.fromEntries(
    Object.entries(results).map(([name, result]) => [
      name,
      {
        status: result.status,
        hasReason: result.bodyText.includes(EXPECTED_REASONS[name]),
      },
    ]),
  );
}

function textLeaksToken(text: string, token: string): boolean {
  const signature = token.split(".")[2];

  if (text.includes(token)) {
    return true;
  }

  return Boolean(signature) && text.includes(signature);
}

async function postMcpInitialize(
  gatewayBaseUrl: string,
  token: string,
): Promise<{ status: number; sessionId: string | null; bodyText: string }> {
  const res = await fetch(`${gatewayBaseUrl}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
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

async function openSession(
  gatewayBaseUrl: string,
  token: string,
): Promise<string> {
  const init = await postMcpInitialize(gatewayBaseUrl, token);

  enforceTrue(
    !(init.status !== 200 || !init.sessionId),
    Error,
    `Expected MCP initialize 200 with session id, got ${init.status}: ${init.bodyText}`,
  );

  return init.sessionId;
}

async function callTool(request: ToolCallRequest): Promise<string> {
  const res = await fetch(`${request.gatewayBaseUrl}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${request.token}`,
      "mcp-session-id": request.sessionId,
      "mcp-protocol-version": "2025-03-26",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "tools/call",
      id: 2,
      params: { name: request.name, arguments: request.args },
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

async function startFloorServer(): Promise<FloorHarness> {
  let mode: "unavailable" | "ok" = "ok";
  const paths: string[] = [];
  const server = createServer((req, res) => {
    const url = req.url ?? "/";

    paths.push(url);

    if (url === "/.well-known/jwks.json" && mode === "ok") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ keys: [FLOOR_JWK] }));

      return;
    }

    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "unavailable" }));
  });

  await listenOnEphemeralPort(server);
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    paths,
    setMode: (next) => {
      mode = next;
    },
    close: () => closeHttpServer(server),
  };
}

async function startLoreApiServer(): Promise<LoreApiHarness> {
  let mode: "ok" | "visit_ended" = "ok";
  const calls: LoreApiCall[] = [];
  const server = createServer(async (req, res) => {
    await drainBody(req);
    const path = req.url ?? "/";

    calls.push({
      method: req.method ?? "GET",
      path,
      authorization: req.headers.authorization,
    });

    if (path === "/api/service-versions") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));

      return;
    }

    if (mode === "visit_ended") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "visit_ended" }));

      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(loreApiBodyFor(path)));
  });

  await listenOnEphemeralPort(server);
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    calls,
    setMode: (next) => {
      mode = next;
    },
    close: () => closeHttpServer(server),
  };
}

function loreApiBodyFor(path: string): unknown {
  if (path.startsWith("/api/search-context")) {
    return { results: [{ content: "auth passage", score: 0.9 }], notes: [] };
  }

  if (path.endsWith("/nodes")) {
    return [];
  }

  if (path.endsWith("/dod")) {
    return { items: [] };
  }

  if (path.startsWith("/api/assembly-runs/")) {
    return { line: { id: "run-123", status: "running" } };
  }

  if (path === "/api/ingest") {
    return { ingested: 1, errors: 0 };
  }

  return { ok: true };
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
