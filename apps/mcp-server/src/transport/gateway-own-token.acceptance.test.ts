import {
  generateKeyPairSync,
  sign as cryptoSign,
  type KeyObject,
} from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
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

const GATEWAY_TOKEN = "gateway-own-token-value";
const SHARED_TOKEN = "shared-admin-token-value";
const TIMEOUT_MS = 5000;
const NOW_MS = Date.parse("2026-11-28T00:00:00.000Z");
const NOW_SEC = Math.floor(NOW_MS / 1000);
const FLOOR_KEY = generateKeyPairSync("ed25519");
const FLOOR_JWK = {
  ...FLOOR_KEY.publicKey.export({ format: "jwk" }),
  kid: "floor-k1",
};
const ENV_KEYS = [
  "LORE_API_URL",
  "LORE_INGEST_TOKEN",
  "LORE_GATEWAY_TOKEN",
  "LORE_CACHE_ENABLED",
] as const;

interface LoreApiCall {
  route: string;
  bearer: string | undefined;
}

describe("the gateway's own token on the gateway", () => {
  const previous = ENV_KEYS.map((key) => process.env[key]);
  const calls: LoreApiCall[] = [];
  const refused = new Set<string>();
  let floor: Server;
  let loreApi: Server;
  let gateway: Server;

  beforeAll(async () => {
    floor = await listening(createServer(serveFloorKeys));
    loreApi = await listening(createServer(recordingLoreApi(calls, refused)));
    process.env.LORE_API_URL = urlOf(loreApi);
    process.env.LORE_CACHE_ENABLED = "false";
    process.env.LORE_INGEST_TOKEN = SHARED_TOKEN;
    process.env.LORE_GATEWAY_TOKEN = GATEWAY_TOKEN;
    gateway = startHttpGatewayFromEnv({
      ...process.env,
      LORE_MCP_PORT: String(await freePort()),
      LORE_METRICS_PORT: String(await freePort()),
      LORE_MCP_SERVER_MODE: "agent",
      FLOOR_API_URL: urlOf(floor),
    });
    await new Promise((resolve) => gateway.once("listening", resolve));
  });

  afterAll(async () => {
    ENV_KEYS.forEach((key, index) => restoreEnv(key, previous[index]));
    await Promise.all([gateway, loreApi, floor].map(closed));
  });

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW_MS, toFake: ["Date"] });
    process.env.LORE_INGEST_TOKEN = SHARED_TOKEN;
    process.env.LORE_GATEWAY_TOKEN = GATEWAY_TOKEN;
  });

  afterEach(() => {
    vi.useRealTimers();
    refused.clear();
  });

  it("reports its build to lore-api at start with LORE_GATEWAY_TOKEN, the shared token being set too", async () => {
    await expect
      .poll(() => bearersOn(calls, "POST /api/service-versions"))
      .toEqual([GATEWAY_TOKEN]);
  });

  it("reads the one skill with LORE_GATEWAY_TOKEN when a pod fetches a catalogue skill with no credential", async () => {
    calls.length = 0;
    const res = await fetchSkill(urlOf(gateway));

    expect({
      status: res.status,
      bearers: bearersOn(calls, SKILL_ROUTE),
    }).toEqual({ status: 200, bearers: [GATEWAY_TOKEN] });
  });

  it("reads the one skill with the shared token while LORE_GATEWAY_TOKEN is unset", async () => {
    delete process.env.LORE_GATEWAY_TOKEN;
    calls.length = 0;
    await fetchSkill(urlOf(gateway));

    expect(bearersOn(calls, SKILL_ROUTE)).toEqual([SHARED_TOKEN]);
  });

  it("asks lore-api with the pod's own gateway token, and with it alone, when the pod sends the token the floor signed", async () => {
    const podToken = signVisitToken(urlOf(floor));

    calls.length = 0;
    const res = await fetchSkill(urlOf(gateway), `Bearer ${podToken}`);

    expect({
      status: res.status,
      bearers: bearersOn(calls, SKILL_ROUTE),
    }).toEqual({ status: 200, bearers: [podToken] });
  });

  it.each([
    ["a header that is no bearer", "Basic dXNlcjpwYXNz"],
    ["a bearer that is no token", "Bearer not-a-token"],
    ["a bearer signed by a key the floor does not publish", "forged"],
  ])(
    "asks lore-api as the gateway itself, never with the caller's credential, and still serves the skill with %s",
    async (_case, header) => {
      const authorization =
        header === "forged"
          ? `Bearer ${signVisitToken(urlOf(floor), generateKeyPairSync("ed25519").privateKey)}`
          : header;

      calls.length = 0;
      const res = await fetchSkill(urlOf(gateway), authorization);

      expect({
        status: res.status,
        bearers: bearersOn(calls, SKILL_ROUTE),
      }).toEqual({ status: 200, bearers: [GATEWAY_TOKEN] });
    },
  );

  it("asks again as the gateway itself, and serves the skill, when lore-api refuses the pod's verified token with 403", async () => {
    const podToken = signVisitToken(urlOf(floor));

    refused.add(podToken);
    calls.length = 0;
    const res = await fetchSkill(urlOf(gateway), `Bearer ${podToken}`);

    expect({
      status: res.status,
      bearers: bearersOn(calls, SKILL_ROUTE),
    }).toEqual({ status: 200, bearers: [podToken, GATEWAY_TOKEN] });
  });

  it("answers 404, asking lore-api nothing, to a request through the public host that carries the pod's verified token", async () => {
    const podToken = signVisitToken(urlOf(floor));

    calls.length = 0;
    const res = await fetchSkill(urlOf(gateway), `Bearer ${podToken}`, {
      "x-forwarded-for": "203.0.113.7",
    });

    expect({ status: res.status, calls }).toEqual({ status: 404, calls: [] });
  });

  it("makes no call to lore-api for a catalogue skill when neither token is set, and answers 502", async () => {
    delete process.env.LORE_GATEWAY_TOKEN;
    delete process.env.LORE_INGEST_TOKEN;
    calls.length = 0;
    const res = await fetchSkill(urlOf(gateway));

    expect({ status: res.status, calls }).toEqual({ status: 502, calls: [] });
  });

  it("sends lore-api the visit's token and never LORE_GATEWAY_TOKEN for an agent visit's tool call", async () => {
    const visitToken = signVisitToken(urlOf(floor));
    const sessionId = await openSession(urlOf(gateway), visitToken);

    calls.length = 0;
    await callSearchContext(urlOf(gateway), sessionId, visitToken);

    expect({
      reached: calls.length > 0,
      bearers: [...new Set(calls.map((call) => call.bearer))],
    }).toEqual({ reached: true, bearers: [visitToken] });
  });
});

function bearersOn(
  calls: LoreApiCall[],
  route: string,
): Array<string | undefined> {
  return calls
    .filter((call) => call.route === route)
    .map((call) => call.bearer);
}

const SKILL_ROUTE = "GET /api/skill-definitions/team-conventions";

function fetchSkill(
  gatewayUrl: string,
  authorization?: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${gatewayUrl}/skills/team-conventions.tar.gz`, {
    headers: authorization ? { ...headers, authorization } : headers,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

function recordingLoreApi(calls: LoreApiCall[], refused: Set<string>) {
  return (req: IncomingMessage, res: ServerResponse) => {
    req.resume();
    req.on("end", () => {
      const path = (req.url ?? "/").split("?")[0];
      const bearer = req.headers.authorization?.replace("Bearer ", "");

      calls.push({ route: `${req.method} ${path}`, bearer });

      if (bearer && refused.has(bearer)) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "forbidden" }));

        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(loreApiBodyFor(path)));
    });
  };
}

function loreApiBodyFor(path: string): unknown {
  if (path === "/api/skill-definitions/team-conventions") {
    return {
      skill: {
        name: "team-conventions",
        title: "Team conventions",
        description: "",
        model: null,
        content: "# Team conventions",
        enabled: true,
        projectId: null,
      },
    };
  }

  if (path === "/api/search-context") {
    return { results: [{ content: "auth passage", score: 0.9 }], notes: [] };
  }

  return { ok: true };
}

function serveFloorKeys(req: IncomingMessage, res: ServerResponse): void {
  if (req.url === "/.well-known/jwks.json") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ keys: [FLOOR_JWK] }));

    return;
  }
  res.writeHead(404).end();
}

function signVisitToken(
  floorUrl: string,
  privateKey: KeyObject = FLOOR_KEY.privateKey,
): string {
  const input = [
    { alg: "EdDSA", typ: "JWT", kid: "floor-k1" },
    {
      iss: floorUrl,
      aud: "lore",
      sub: "visit-1",
      run: "run-123",
      repo: "github.com/re-cinq/lore",
      scope: "context:read",
      iat: NOW_SEC,
      exp: NOW_SEC + 3600,
    },
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  const signature = cryptoSign(null, Buffer.from(input), privateKey);

  return `${input}.${signature.toString("base64url")}`;
}

async function openSession(gatewayUrl: string, token: string): Promise<string> {
  const res = await fetch(`${gatewayUrl}/mcp`, {
    method: "POST",
    headers: mcpHeaders(token),
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "initialize",
      id: 1,
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "own-token-acceptance", version: "1.0.0" },
      },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  await res.text();

  return res.headers.get("mcp-session-id") ?? "";
}

async function callSearchContext(
  gatewayUrl: string,
  sessionId: string,
  token: string,
): Promise<void> {
  const res = await fetch(`${gatewayUrl}/mcp`, {
    method: "POST",
    headers: {
      ...mcpHeaders(token),
      "mcp-session-id": sessionId,
      "mcp-protocol-version": "2025-03-26",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "tools/call",
      id: 2,
      params: {
        name: "lore_search_context",
        arguments: { query: "auth flow", repo: "re-cinq/lore" },
      },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  await res.text();
}

function mcpHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
}

function urlOf(server: Server): string {
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function listening(server: Server): Promise<Server> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function closed(server: Server | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (!server) {
      resolve();

      return;
    }
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

async function freePort(): Promise<number> {
  const probe = await listening(createServer());
  const { port } = probe.address() as AddressInfo;

  await closed(probe);

  return port;
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];

    return;
  }
  process.env[key] = value;
}
