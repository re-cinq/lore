import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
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
const FLOOR_JWK = {
  ...FLOOR_KEY.publicKey.export({ format: "jwk" }),
  kid: "floor-k1",
};

const WRITE_TOOLS = [
  "lore_write_memory",
  "lore_write_episode",
  "lore_delete_memory",
  "lore_ingest_files",
  "lore_plan_edit",
];

const TOOLS_LORE_API_REFUSES_A_VISIT_TOKEN = [
  "lore_agent_stats",
  "lore_get_analytics",
  "lore_list_repos",
  "lore_my_usage",
  "lore_onboard_repo",
  "lore_retry_station",
  "lore_versions",
];

const READ_TOOLS = [
  "lore_search_context",
  "lore_assemble_context",
  "lore_query_graph",
  "lore_read_memory",
  "lore_list_memories",
  "lore_search_memory",
  "lore_get_run",
];

interface ServerHarness {
  baseUrl: string;
  close: () => Promise<void>;
}

describe("MCP gateway hides Lore write tools from read-only runs (FR-095)", () => {
  let floor: ServerHarness;
  let loreApi: ServerHarness;
  let gateway: Server;
  let gatewayBaseUrl: string;
  let previousApiUrl: string | undefined;
  let previousIngestToken: string | undefined;

  beforeAll(async () => {
    previousApiUrl = process.env.LORE_API_URL;
    previousIngestToken = process.env.LORE_INGEST_TOKEN;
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
    restoreEnv("LORE_API_URL", previousApiUrl);
    restoreEnv("LORE_INGEST_TOKEN", previousIngestToken);
    await closeHttpServer(gateway);
    await loreApi.close();
    await floor.close();
  });

  beforeEach(() => {
    vi.useFakeTimers({ now: BASE_NOW_MS, toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-095",
  })(
    "offers no Lore write tool in tools/list for a read-only visit token while keeping read tools and still offering write tools when context:write is granted",
    async () => {
      const readToken = signVisitToken(
        floor.baseUrl,
        "visit-below-write",
        "context:read",
      );
      const writeToken = signVisitToken(
        floor.baseUrl,
        "visit-write",
        "context:read context:write",
      );
      const readSession = await openSession(gatewayBaseUrl, readToken);
      const writeSession = await openSession(gatewayBaseUrl, writeToken);

      const readTools = await listToolNames(
        gatewayBaseUrl,
        readSession,
        readToken,
      );
      const writeTools = await listToolNames(
        gatewayBaseUrl,
        writeSession,
        writeToken,
      );

      expect({
        offeredWriteToolsOnReadOnly: WRITE_TOOLS.filter((name) =>
          readTools.includes(name),
        ),
        missingReadToolsOnReadOnly: READ_TOOLS.filter(
          (name) => !readTools.includes(name),
        ),
        offeredContextWriteToolsWhenGranted: WRITE_TOOLS.filter((name) =>
          writeTools.includes(name),
        ),
      }).toEqual({
        offeredWriteToolsOnReadOnly: [],
        missingReadToolsOnReadOnly: [],
        offeredContextWriteToolsWhenGranted: WRITE_TOOLS,
      });
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-095",
  })(
    "leaves tools/list unfiltered for a static-token caller that carries no scopes",
    async () => {
      const session = await openSession(gatewayBaseUrl, STATIC_AUTH_TOKEN);

      const tools = await listToolNames(
        gatewayBaseUrl,
        session,
        STATIC_AUTH_TOKEN,
      );

      expect(
        [
          ...READ_TOOLS,
          ...WRITE_TOOLS,
          ...TOOLS_LORE_API_REFUSES_A_VISIT_TOKEN,
        ].filter((name) => !tools.includes(name)),
      ).toEqual([]);
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-095",
  })(
    "offers a token granted context:read and context:write every tool the gateway offers a static-token caller but the named ones lore-api refuses a visit token, so no other agent tool is left without a scope",
    async () => {
      const writeToken = signVisitToken(
        floor.baseUrl,
        "visit-write-every-tool",
        "context:read context:write",
      );
      const staticSession = await openSession(
        gatewayBaseUrl,
        STATIC_AUTH_TOKEN,
      );
      const writeSession = await openSession(gatewayBaseUrl, writeToken);

      const everyTool = await listToolNames(
        gatewayBaseUrl,
        staticSession,
        STATIC_AUTH_TOKEN,
      );
      const offered = await listToolNames(
        gatewayBaseUrl,
        writeSession,
        writeToken,
      );

      expect({
        tools: everyTool.length > 0,
        withheld: everyTool.filter((name) => !offered.includes(name)).sort(),
      }).toEqual({
        tools: true,
        withheld: TOOLS_LORE_API_REFUSES_A_VISIT_TOKEN,
      });
    },
  );
});

async function openSession(baseUrl: string, token: string): Promise<string> {
  const response = await postMcp(baseUrl, token, undefined, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "below-write-test", version: "1.0.0" },
    },
  });

  const sessionId = response.headers.get("mcp-session-id");

  enforceTrue(
    response.status === 200 && sessionId,
    Error,
    `expected 200 and mcp-session-id, got ${response.status}`,
  );

  return sessionId;
}

async function listToolNames(
  baseUrl: string,
  sessionId: string,
  token: string,
): Promise<string[]> {
  const response = await postMcp(baseUrl, token, sessionId, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
    params: {},
  });
  const text = await response.text();
  const payload = parseMcpPayload(text) as {
    result?: { tools?: Array<{ name: string }> };
  };

  return (payload.result?.tools ?? []).map((tool) => tool.name);
}

function postMcp(
  baseUrl: string,
  token: string,
  sessionId: string | undefined,
  body: Record<string, unknown>,
): Promise<Response> {
  return fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
  });
}

function parseMcpPayload(body: string): unknown {
  const trimmed = body.trim();

  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed);
  }

  const dataLine = trimmed
    .split(/\r?\n/)
    .find((line) => line.startsWith("data: "));

  return dataLine ? JSON.parse(dataLine.slice("data: ".length)) : {};
}

function signVisitToken(
  issuer: string,
  visitId: string,
  scope: string,
): string {
  const header = encodeB64Url({
    alg: "EdDSA",
    typ: "JWT",
    kid: FLOOR_JWK.kid,
  });
  const payload = encodeB64Url({
    iss: issuer,
    aud: "lore",
    sub: visitId,
    run: "run-bw-1",
    repo: "acme/app",
    scope,
    iat: BASE_NOW_SEC - 10,
    exp: BASE_NOW_SEC + 300,
  });
  const input = `${header}.${payload}`;
  const sig = cryptoSign(null, Buffer.from(input), FLOOR_KEY.privateKey);

  return `${input}.${sig.toString("base64url")}`;
}

function encodeB64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

async function startFloorServer(): Promise<ServerHarness> {
  const server = createServer((req, res) => {
    if (req.url === "/.well-known/jwks.json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ keys: [FLOOR_JWK] }));

      return;
    }

    res.writeHead(404).end();
  });

  await listenOnFreePort(server);

  return {
    baseUrl: serverBaseUrl(server),
    close: () => closeHttpServer(server),
  };
}

async function startLoreApiServer(): Promise<ServerHarness> {
  const server = createServer(async (req, res) => {
    await drainBody(req);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });

  await listenOnFreePort(server);

  return {
    baseUrl: serverBaseUrl(server),
    close: () => closeHttpServer(server),
  };
}

function drainBody(req: IncomingMessage): Promise<void> {
  return new Promise((resolve) => {
    req.resume();
    req.on("end", () => resolve());
  });
}

function restoreEnv(key: string, previous: string | undefined): void {
  if (previous === undefined) {
    delete process.env[key];

    return;
  }

  process.env[key] = previous;
}

async function findFreePort(): Promise<number> {
  const probe = createServer();

  await listenOnFreePort(probe);
  const port = (probe.address() as AddressInfo).port;

  await closeHttpServer(probe);

  return port;
}

function serverBaseUrl(server: Server): string {
  const address = server.address() as AddressInfo;

  return `http://127.0.0.1:${address.port}`;
}

function listenOnFreePort(server: Server): Promise<void> {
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

function closeHttpServer(server: Server | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (!server) {
      resolve();

      return;
    }

    server.close(() => resolve());
  });
}
