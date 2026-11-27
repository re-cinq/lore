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

interface FloorHarness {
  baseUrl: string;
  close: () => Promise<void>;
}

interface LoreApiCall {
  method: string;
  path: string;
}

interface LoreApiHarness {
  baseUrl: string;
  calls: LoreApiCall[];
  close: () => Promise<void>;
}

interface ToolInvocation {
  gatewayBaseUrl: string;
  sessionId: string;
  token: string;
  loreApi: LoreApiHarness;
  name: string;
  args: Record<string, unknown>;
}

interface ToolCallOutcome {
  status: number;
  refused: boolean;
  reachedLoreApi: boolean;
  bodyText: string;
}

describe("MCP gateway per-tool scope enforcement (FR-194)", () => {
  let floor: FloorHarness;
  let loreApi: LoreApiHarness;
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
    loreApi.calls.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-194",
  })(
    "refuses write tools and allows read tools for the token's own repository when the visit token carries only context:read",
    async () => {
      const token = signVisitToken(floor.baseUrl, "visit-read", "context:read");
      const sessionId = await openSession(gatewayBaseUrl, token);
      const call = (name: string, args: Record<string, unknown>) =>
        invokeTool({
          gatewayBaseUrl,
          sessionId,
          token,
          loreApi,
          name,
          args,
        });

      const writeMemory = await call("lore_write_memory", {
        key: "k1",
        value: "v1",
        repo: "re-cinq/lore",
      });
      const writeEpisode = await call("lore_write_episode", {
        content: "obs",
        ref: "re-cinq/lore#1",
      });
      const deleteMemory = await call("lore_delete_memory", {
        key: "k1",
        repo: "re-cinq/lore",
      });

      const searchContext = await call("lore_search_context", {
        query: "auth flow",
        repo: "re-cinq/lore",
      });
      const assembleContext = await call("lore_assemble_context", {
        query: "auth flow",
        repo: "re-cinq/lore",
      });
      const queryGraph = await call("lore_query_graph", {
        entity: "lore-api",
        repo: "re-cinq/lore",
      });

      expect({
        writeMemory: summarizeOutcome(writeMemory),
        writeEpisode: summarizeOutcome(writeEpisode),
        deleteMemory: summarizeOutcome(deleteMemory),
        searchContext: summarizeOutcome(searchContext),
        assembleContext: summarizeOutcome(assembleContext),
        queryGraph: summarizeOutcome(queryGraph),
      }).toEqual({
        writeMemory: { refused: true, reachedLoreApi: false },
        writeEpisode: { refused: true, reachedLoreApi: false },
        deleteMemory: { refused: true, reachedLoreApi: false },
        searchContext: { refused: false, reachedLoreApi: true },
        assembleContext: { refused: false, reachedLoreApi: true },
        queryGraph: { refused: false, reachedLoreApi: true },
      });
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-194",
  })(
    "refuses read tools and allows write tools for the token's own repository when the visit token carries only context:write",
    async () => {
      const token = signVisitToken(
        floor.baseUrl,
        "visit-write",
        "context:write",
      );
      const sessionId = await openSession(gatewayBaseUrl, token);
      const callOutcome = async (name: string, args: Record<string, unknown>) =>
        summarizeOutcome(
          await invokeTool({
            gatewayBaseUrl,
            sessionId,
            token,
            loreApi,
            name,
            args,
          }),
        );

      expect({
        searchContext: await callOutcome("lore_search_context", {
          query: "auth flow",
          repo: "re-cinq/lore",
        }),
        assembleContext: await callOutcome("lore_assemble_context", {
          query: "auth flow",
          repo: "re-cinq/lore",
        }),
        queryGraph: await callOutcome("lore_query_graph", {
          entity: "lore-api",
          repo: "re-cinq/lore",
        }),
        readMemory: await callOutcome("lore_read_memory", {
          key: "k1",
          repo: "re-cinq/lore",
        }),
        listMemories: await callOutcome("lore_list_memories", {
          repo: "re-cinq/lore",
        }),
        searchMemory: await callOutcome("lore_search_memory", {
          query: "auth",
          repo: "re-cinq/lore",
        }),
        writeMemory: await callOutcome("lore_write_memory", {
          key: "k1",
          value: "v1",
          repo: "re-cinq/lore",
        }),
        writeEpisode: await callOutcome("lore_write_episode", {
          content: "obs",
          ref: "re-cinq/lore#1",
        }),
      }).toEqual({
        searchContext: { refused: true, reachedLoreApi: false },
        assembleContext: { refused: true, reachedLoreApi: false },
        queryGraph: { refused: true, reachedLoreApi: false },
        readMemory: { refused: true, reachedLoreApi: false },
        listMemories: { refused: true, reachedLoreApi: false },
        searchMemory: { refused: true, reachedLoreApi: false },
        writeMemory: { refused: false, reachedLoreApi: true },
        writeEpisode: { refused: false, reachedLoreApi: true },
      });
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-194",
  })(
    "refuses tools on the token's own repository for unrelated scopes and enforces per-request scopes on an existing session",
    async () => {
      const adminOnlyToken = signVisitToken(
        floor.baseUrl,
        "visit-admin-only",
        "admin",
      );
      const adminSession = await openSession(gatewayBaseUrl, adminOnlyToken);
      const adminSearch = await invokeTool({
        gatewayBaseUrl,
        sessionId: adminSession,
        token: adminOnlyToken,
        loreApi,
        name: "lore_search_context",
        args: { query: "auth flow", repo: "re-cinq/lore" },
      });
      const adminWrite = await invokeTool({
        gatewayBaseUrl,
        sessionId: adminSession,
        token: adminOnlyToken,
        loreApi,
        name: "lore_write_memory",
        args: { key: "k1", value: "v1", repo: "re-cinq/lore" },
      });

      const fullToken = signVisitToken(
        floor.baseUrl,
        "visit-full",
        "context:read context:write",
      );
      const readOnlyToken = signVisitToken(
        floor.baseUrl,
        "visit-narrow",
        "context:read",
      );
      const fullSession = await openSession(gatewayBaseUrl, fullToken);
      const narrowedWrite = await invokeTool({
        gatewayBaseUrl,
        sessionId: fullSession,
        token: readOnlyToken,
        loreApi,
        name: "lore_write_memory",
        args: { key: "k2", value: "v2", repo: "re-cinq/lore" },
      });

      expect({
        adminSearch: summarizeOutcome(adminSearch),
        adminWrite: summarizeOutcome(adminWrite),
        narrowedWrite: summarizeOutcome(narrowedWrite),
      }).toEqual({
        adminSearch: { refused: true, reachedLoreApi: false },
        adminWrite: { refused: true, reachedLoreApi: false },
        narrowedWrite: { refused: true, reachedLoreApi: false },
      });
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-194",
  })(
    "refuses a write tool outside the context tool list, lore_plan_edit, when the visit token carries only context:read",
    async () => {
      const token = signVisitToken(
        floor.baseUrl,
        "visit-read-plan",
        "context:read",
      );
      const sessionId = await openSession(gatewayBaseUrl, token);
      const planEdit = await invokeTool({
        gatewayBaseUrl,
        sessionId,
        token,
        loreApi,
        name: "lore_plan_edit",
        args: { plan_id: "plan-1", op: { type: "append-block", text: "x" } },
      });

      expect(summarizeOutcome(planEdit)).toEqual({
        refused: true,
        reachedLoreApi: false,
      });
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-194",
  })(
    "refuses read and write tools when the visit token carries only scopes that merely contain context:read or context:write as a substring",
    async () => {
      const token = signVisitToken(
        floor.baseUrl,
        "visit-lookalike",
        "context:readwrite context:write-all xcontext:read",
      );
      const sessionId = await openSession(gatewayBaseUrl, token);
      const call = (name: string, args: Record<string, unknown>) =>
        invokeTool({
          gatewayBaseUrl,
          sessionId,
          token,
          loreApi,
          name,
          args,
        });

      const searchContext = await call("lore_search_context", {
        query: "auth flow",
        repo: "re-cinq/lore",
      });
      const writeMemory = await call("lore_write_memory", {
        key: "k1",
        value: "v1",
        repo: "re-cinq/lore",
      });

      expect({
        searchContext: summarizeOutcome(searchContext),
        writeMemory: summarizeOutcome(writeMemory),
      }).toEqual({
        searchContext: { refused: true, reachedLoreApi: false },
        writeMemory: { refused: true, reachedLoreApi: false },
      });
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-194",
  })(
    "refuses a tool that declares no scope even when the visit token carries both context:read and context:write",
    async () => {
      const token = signVisitToken(
        floor.baseUrl,
        "visit-full-plan",
        "context:read context:write",
      );
      const sessionId = await openSession(gatewayBaseUrl, token);
      const planEdit = await invokeTool({
        gatewayBaseUrl,
        sessionId,
        token,
        loreApi,
        name: "lore_plan_edit",
        args: { plan_id: "plan-1", op: { type: "append-block", text: "x" } },
      });

      expect(summarizeOutcome(planEdit)).toEqual({
        refused: true,
        reachedLoreApi: false,
      });
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-194",
  })(
    "does not scope-check a caller that authenticates with the static token",
    async () => {
      const sessionId = await openSession(gatewayBaseUrl, STATIC_AUTH_TOKEN);
      const writeMemory = await invokeTool({
        gatewayBaseUrl,
        sessionId,
        token: STATIC_AUTH_TOKEN,
        loreApi,
        name: "lore_write_memory",
        args: { key: "k1", value: "v1", repo: "re-cinq/lore" },
      });

      expect(summarizeOutcome(writeMemory)).toEqual({
        refused: false,
        reachedLoreApi: true,
      });
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-194",
  })(
    "refuses lore_ingest_files for a context:read token and lore_get_run for a context:write token",
    async () => {
      const readToken = signVisitToken(
        floor.baseUrl,
        "visit-read-ingest",
        "context:read",
      );
      const readSession = await openSession(gatewayBaseUrl, readToken);
      const ingest = await invokeTool({
        gatewayBaseUrl,
        sessionId: readSession,
        token: readToken,
        loreApi,
        name: "lore_ingest_files",
        args: { repo: "re-cinq/lore", files: ["README.md"] },
      });
      const writeToken = signVisitToken(
        floor.baseUrl,
        "visit-write-run",
        "context:write",
      );
      const writeSession = await openSession(gatewayBaseUrl, writeToken);
      const getRun = await invokeTool({
        gatewayBaseUrl,
        sessionId: writeSession,
        token: writeToken,
        loreApi,
        name: "lore_get_run",
        args: { run_id: "run-123" },
      });

      expect({
        ingest: summarizeOutcome(ingest),
        getRun: summarizeOutcome(getRun),
      }).toEqual({
        ingest: { refused: true, reachedLoreApi: false },
        getRun: { refused: true, reachedLoreApi: false },
      });
    },
  );
});

function summarizeOutcome(outcome: ToolCallOutcome) {
  return {
    refused: outcome.refused,
    reachedLoreApi: outcome.reachedLoreApi,
  };
}

function signVisitToken(floorUrl: string, visitId: string, scope: string) {
  const header = encodeSegment({ alg: "EdDSA", typ: "JWT", kid: "floor-k1" });
  const payload = encodeSegment({
    iss: floorUrl,
    aud: "lore",
    sub: visitId,
    run: "run-123",
    repo: "github.com/re-cinq/lore",
    scope,
    iat: BASE_NOW_SEC,
    exp: BASE_NOW_SEC + 3600,
  });
  const input = `${header}.${payload}`;
  const signature = cryptoSign(
    null,
    Buffer.from(input),
    FLOOR_KEY.privateKey,
  ).toString("base64url");

  return `${input}.${signature}`;
}

function encodeSegment(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

async function openSession(
  gatewayBaseUrl: string,
  token: string,
): Promise<string> {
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
        clientInfo: { name: "scope-acceptance", version: "1.0.0" },
      },
    }),
    signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
  });
  const sessionId = res.headers.get("mcp-session-id");
  const bodyText = await res.text();

  enforceTrue(
    !(res.status !== 200 || !sessionId),
    Error,
    `Expected MCP initialize 200 with session id, got ${res.status}: ${bodyText}`,
  );

  return sessionId;
}

async function invokeTool(request: ToolInvocation): Promise<ToolCallOutcome> {
  const callsBefore = nonVersionCallsCount(request.loreApi.calls);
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
  const body = (await res.json()) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
    error?: { message?: string };
  };
  const bodyText = extractToolText(body);
  const reachedLoreApi =
    nonVersionCallsCount(request.loreApi.calls) > callsBefore;

  return {
    status: res.status,
    refused: isRefusal(res.status, body, bodyText),
    reachedLoreApi,
    bodyText,
  };
}

function nonVersionCallsCount(calls: LoreApiCall[]): number {
  return calls.filter((call) => call.path !== "/api/service-versions").length;
}

function extractToolText(body: {
  result?: { content?: Array<{ text?: string }> };
  error?: { message?: string };
}): string {
  const firstContent = firstContentText(body.result?.content);

  return firstContent ?? body.error?.message ?? JSON.stringify(body);
}

function firstContentText(
  content: Array<{ text?: string }> | undefined,
): string | undefined {
  return content?.[0]?.text;
}

function isRefusal(
  status: number,
  body: {
    result?: { isError?: boolean };
    error?: { message?: string };
  },
  bodyText: string,
): boolean {
  if (status === 403 || Boolean(body.error) || Boolean(body.result?.isError)) {
    return true;
  }

  return /scope|denied|refus|forbidden|insufficient/i.test(bodyText);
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

    calls.push({ method: req.method ?? "GET", path });

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(loreApiBodyFor(path)));
  });

  await listenOnEphemeralPort(server);
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    calls,
    close: () => closeHttpServer(server),
  };
}

function loreApiBodyFor(path: string): unknown {
  if (path.startsWith("/api/search-context")) {
    return { results: [{ content: "auth passage", score: 0.9 }], notes: [] };
  }

  if (path.startsWith("/api/context")) {
    return {
      text: "assembled context",
      sections: [{ header: "Conventions", tokens: 10, truncated: false }],
      template: "default",
    };
  }

  if (path.startsWith("/api/graph")) {
    return { edges: [] };
  }

  if (path.startsWith("/api/memory")) {
    return {
      key: "k1",
      version: 1,
      agent_id: "test",
      created_at: "2026-11-26T00:00:00.000Z",
    };
  }

  if (path.startsWith("/api/episode")) {
    return {
      status: "ok",
      episode_id: "ep-1",
      source: "manual",
      ref: "re-cinq/lore#1",
    };
  }

  return { ok: true };
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];

    return;
  }

  process.env[key] = value;
}

function drainBody(req: IncomingMessage): Promise<void> {
  return new Promise((resolve) => {
    req.resume();
    req.on("end", resolve);
  });
}

async function findFreePort(): Promise<number> {
  const probe = createServer();

  await listenOnEphemeralPort(probe);
  const { port } = probe.address() as AddressInfo;

  await closeHttpServer(probe);

  return port;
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

function closeHttpServer(server: Server | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (!server) {
      resolve();

      return;
    }
    server.close(() => resolve());
  });
}
