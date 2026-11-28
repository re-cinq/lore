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
const RUN_UUID = "3f2b8c1e-5a4d-4c6b-9e7f-0a1b2c3d4e5f";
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

describe("MCP gateway refuses static lore-mcp-auth in agent mode (FR-046, SC-005)", () => {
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
    loreApi.calls.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.extend({ spec: "specs/visit-gateway-token/spec.md#FR-046" })(
    "refuses the static lore-mcp-auth bearer with 401 in agent mode on initialize and open-session tool calls, and starts without LORE_MCP_AUTH_TOKEN while accepting EdDSA gateway tokens",
    async () => {
      const gatewayToken = signGatewayJwt(baseClaims(floor.baseUrl, "visit-1"));
      const initStatic = await postInitialize(
        gatewayBaseUrl,
        STATIC_AUTH_TOKEN,
        RUN_UUID,
      );
      const initGateway = await postInitialize(gatewayBaseUrl, gatewayToken);

      enforceTrue(
        initGateway.sessionId !== null,
        Error,
        "expected valid gateway token to open an MCP session",
      );

      const toolStatic = await postToolCall(
        gatewayBaseUrl,
        initGateway.sessionId,
        STATIC_AUTH_TOKEN,
        "static caller",
      );
      const toolGateway = await postToolCall(
        gatewayBaseUrl,
        initGateway.sessionId,
        gatewayToken,
        "gateway caller",
      );
      const withoutStaticOutcome = await verifyAgentModeWithoutStaticToken(
        floor.baseUrl,
        loreApi.baseUrl,
        gatewayToken,
      );

      expect({
        initStaticStatus: initStatic.status,
        initStaticSession: initStatic.sessionId,
        initStaticErrorCode: readJsonRpcErrorCode(initStatic.bodyText),
        initGatewayStatus: initGateway.status,
        initGatewayHasSession: Boolean(initGateway.sessionId),
        toolStaticStatus: toolStatic.status,
        toolGatewayStatus: toolGateway.status,
        forwardedAuths: dataCalls(loreApi),
        withoutStaticOutcome,
      }).toEqual({
        initStaticStatus: 401,
        initStaticSession: null,
        initStaticErrorCode: -32001,
        initGatewayStatus: 200,
        initGatewayHasSession: true,
        toolStaticStatus: 401,
        toolGatewayStatus: 200,
        forwardedAuths: [`Bearer ${gatewayToken}`],
        withoutStaticOutcome: {
          refusedStaticStatus: 401,
          acceptedGatewayStatus: 200,
          acceptedGatewayHasSession: true,
        },
      });
    },
  );

  it("refuses a write tool call carrying the static lore-mcp-auth bearer in agent mode with 401 and writes nothing to lore-api", async () => {
    const gatewayToken = signGatewayJwt(baseClaims(floor.baseUrl, "visit-w"));
    const opened = await postInitialize(gatewayBaseUrl, gatewayToken);

    enforceTrue(
      opened.sessionId !== null,
      Error,
      "expected valid gateway token to open an MCP session",
    );
    loreApi.calls.length = 0;
    const response = await fetch(`${gatewayBaseUrl}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${STATIC_AUTH_TOKEN}`,
        "mcp-session-id": opened.sessionId,
        "mcp-protocol-version": "2025-03-26",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "tools/call",
        id: 3,
        params: {
          name: "lore_ingest_files",
          arguments: { files: ["README.md"], repo: "re-cinq/lore" },
        },
      }),
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    });

    await response.text();

    expect({ status: response.status, writes: dataCalls(loreApi) }).toEqual({
      status: 401,
      writes: [],
    });
  });

  it("refuses to start in agent mode with only the static lore-mcp-auth token and no FLOOR_API_URL", async () => {
    const port = await findFreePort();
    const metricsPort = await findFreePort();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LORE_MCP_PORT: String(port),
      LORE_METRICS_PORT: String(metricsPort),
      LORE_MCP_SERVER_MODE: "agent",
      LORE_MCP_AUTH_TOKEN: STATIC_AUTH_TOKEN,
      LORE_API_URL: loreApi.baseUrl,
    };

    delete env.FLOOR_API_URL;
    let started: Server | undefined;

    try {
      expect(() => {
        started = startHttpGatewayFromEnv(env);
      }).toThrow(/must be set/);
    } finally {
      await closeHttpServer(started);
    }
  });
});

async function verifyAgentModeWithoutStaticToken(
  floorApiUrl: string,
  loreApiUrl: string,
  gatewayToken: string,
): Promise<{
  refusedStaticStatus: number;
  acceptedGatewayStatus: number;
  acceptedGatewayHasSession: boolean;
}> {
  const port = await findFreePort();
  const metricsPort = await findFreePort();
  const envWithoutStatic: NodeJS.ProcessEnv = {
    ...process.env,
    LORE_MCP_PORT: String(port),
    LORE_METRICS_PORT: String(metricsPort),
    LORE_MCP_SERVER_MODE: "agent",
    LORE_API_URL: loreApiUrl,
    FLOOR_API_URL: floorApiUrl,
  };

  delete envWithoutStatic.LORE_MCP_AUTH_TOKEN;
  delete envWithoutStatic.LORE_INGEST_TOKEN;
  const isolatedGateway = startHttpGatewayFromEnv(envWithoutStatic);

  try {
    await waitForListening(isolatedGateway);
    const baseUrl = `http://127.0.0.1:${port}`;
    const refusedStatic = await postInitialize(baseUrl, STATIC_AUTH_TOKEN);
    const acceptedGateway = await postInitialize(baseUrl, gatewayToken);

    return {
      refusedStaticStatus: refusedStatic.status,
      acceptedGatewayStatus: acceptedGateway.status,
      acceptedGatewayHasSession: Boolean(acceptedGateway.sessionId),
    };
  } finally {
    await closeHttpServer(isolatedGateway);
  }
}

function dataCalls(loreApi: LoreApiHarness): Array<string | undefined> {
  return loreApi.calls
    .filter((call) => call.path !== "/api/service-versions")
    .map((call) => call.authorization);
}

function readJsonRpcErrorCode(bodyText: string): number | undefined {
  try {
    const parsed = JSON.parse(bodyText) as { error?: { code?: number } };

    return parsed.error?.code;
  } catch {
    return undefined;
  }
}

function baseClaims(
  floorApiUrl: string,
  visitId: string,
): Record<string, unknown> {
  return {
    iss: floorApiUrl,
    aud: "lore",
    sub: visitId,
    run: RUN_UUID,
    repo: "github.com/re-cinq/lore",
    scope: "context:read context:write",
    iat: BASE_NOW_SEC,
    exp: BASE_NOW_SEC + 300,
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

async function postInitialize(
  gatewayBaseUrl: string,
  bearer: string,
  runId?: string,
): Promise<{ status: number; sessionId: string | null; bodyText: string }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${bearer}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };

  if (runId) {
    headers["X-Lore-Run-Id"] = runId;
  }

  const response = await fetch(`${gatewayBaseUrl}/mcp`, {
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
  const bodyText = await response.text();

  return {
    status: response.status,
    sessionId: response.headers.get("mcp-session-id"),
    bodyText,
  };
}

async function postToolCall(
  gatewayBaseUrl: string,
  sessionId: string,
  bearer: string,
  query: string,
): Promise<{ status: number; bodyText: string }> {
  const response = await fetch(`${gatewayBaseUrl}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${bearer}`,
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
        arguments: { query, repo: "re-cinq/lore" },
      },
    }),
    signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
  });
  const bodyText = await response.text();

  return { status: response.status, bodyText };
}

async function startFloorServer(): Promise<FloorHarness> {
  const server = createServer((req, res) => {
    const url = req.url ?? "";

    if (url === "/.well-known/jwks.json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ keys: [FLOOR_JWK] }));

      return;
    }

    res.writeHead(404).end();
  });

  await listenOnLoopback(server);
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
    const path = req.url ?? "";

    calls.push({
      method: req.method ?? "GET",
      path,
      authorization: req.headers.authorization,
    });

    if (path === "/api/service-versions") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ recorded: true }));

      return;
    }

    if (path.startsWith("/api/search-context")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          passages: [{ source: "CLAUDE.md", content: "auth passage" }],
        }),
      );

      return;
    }

    res.writeHead(404).end();
  });

  await listenOnLoopback(server);
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    calls,
    close: () => closeHttpServer(server),
  };
}

async function drainBody(req: IncomingMessage): Promise<void> {
  for await (const chunk of req) {
    void chunk;
  }
}

function listenOnLoopback(server: Server): Promise<void> {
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

  await listenOnLoopback(probe);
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
