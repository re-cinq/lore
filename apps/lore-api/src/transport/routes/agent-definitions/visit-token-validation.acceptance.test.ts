import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import type { Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { InMemoryAgentDefinitions } from "@re-cinq/lore-shared/project/agents/agent-defs-floor.fixture.js";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
  type MockPool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

const ORIGINAL_ENV = { ...process.env };

const GENERAL_SETTINGS = {
  model: "claude-sonnet-4-6",
  prompt: "Help with repository tasks.",
  image: "ghcr.io/re-cinq/agent:1",
  timeoutMinutes: 30,
};

async function startFloorHarness() {
  let store = new InMemoryAgentDefinitions();
  let puts = 0;

  const server = createServer(
    (req: IncomingMessage, res: ServerResponse): void => {
      void handleFloorRequest(req, res, store, () => {
        puts += 1;
      });
    },
  );

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}`,
    get: (id: string) => store.get(id),
    putCount: () => puts,
    resetPuts: () => {
      puts = 0;
    },
    reset: async () => {
      store = new InMemoryAgentDefinitions();
      await store.put("general", { settings: GENERAL_SETTINGS });
      puts = 0;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

async function handleFloorRequest(
  req: IncomingMessage,
  res: ServerResponse,
  store: InMemoryAgentDefinitions,
  recordPut: () => void,
) {
  const match = (req.url ?? "").match(/^\/agent-definitions\/([^/?]+)$/);

  if (!match) {
    res.writeHead(404).end();

    return;
  }
  const id = decodeURIComponent(match[1]);
  const routes: Record<string, () => Promise<void>> = {
    GET: () => replyFloorGet(res, store, id),
    PUT: () =>
      replyFloorPut(req, res, (body) => {
        recordPut();

        return store.put(id, body);
      }),
  };
  const handler = routes[req.method ?? ""];

  if (!handler) {
    res.writeHead(405).end();

    return;
  }
  await handler();
}

async function replyFloorGet(
  res: ServerResponse,
  store: InMemoryAgentDefinitions,
  id: string,
) {
  const row = await store.get(id);

  if (!row) {
    res.writeHead(404).end();

    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(row));
}

async function replyFloorPut(
  req: IncomingMessage,
  res: ServerResponse,
  save: (
    body: Parameters<InMemoryAgentDefinitions["put"]>[1],
  ) => Promise<unknown>,
) {
  const raw = await readBody(req);
  const result = await save(
    JSON.parse(raw) as Parameters<InMemoryAgentDefinitions["put"]>[1],
  );

  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(result));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];

    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function createApiHarness(pool: MockPool) {
  pool.query.mockResolvedValue({ rows: [] });
  pool.__client.query.mockResolvedValue({ rows: [] });
  setPool(pool as unknown as Pool);
  const server = buildServer(() => pool as unknown as Pool);

  const send = (
    method: "POST" | "PUT",
    url: string,
    payload: Record<string, unknown>,
  ) =>
    server.inject({
      method,
      url,
      headers: AUTH,
      payload,
    });

  return { send };
}

function responseServers(res: { result: unknown }): unknown {
  const body = res.result as
    { agent?: { config?: { mcp_servers?: unknown } } } | undefined;

  return body?.agent?.config?.mcp_servers;
}

function firstVariantServers(
  stored: Awaited<ReturnType<InMemoryAgentDefinitions["get"]>>,
): unknown {
  const variant = Object.values(stored?.body.variants ?? {})[0];

  return variant?.config?.mcp_servers;
}

async function sendServerToSaveRoutes(
  api: ReturnType<typeof createApiHarness>,
  server: Record<string, unknown>,
): Promise<Array<[number, string | undefined]>> {
  const responses = [
    await api.send("POST", "/api/repos/acme/app/agent-definitions", {
      name: "general",
      mcp_servers: [server],
    }),
    await api.send("PUT", "/api/repos/acme/app/agent-definitions/general", {
      mcp_servers: [server],
    }),
    await api.send("PUT", "/api/agent-definitions/general", {
      mcp_servers: [server],
    }),
  ];

  return responses.map((res) => [res.statusCode, responseError(res)]);
}

function responseError(res: { result: unknown }): string | undefined {
  return (res.result as { error?: string } | undefined)?.error;
}

describe("agent definition save visit_token validation (FR-013)", () => {
  let floor: Awaited<ReturnType<typeof startFloorHarness>>;

  beforeAll(async () => {
    floor = await startFloorHarness();
  });

  afterAll(async () => {
    await floor.close();
  });

  beforeEach(async () => {
    await floor.reset();
    delete process.env.LORE_DGRAPH_HTTP;
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.FLOOR_SERVICE_TOKEN = "floor-test-token";
    process.env.FLOOR_API_URL = floor.url;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    setPool(null as never);
  });

  it("saves visit_token on POST and PUT repo agent definitions when headers_secret is absent", async () => {
    const api = createApiHarness(makePool());
    const createdServer = {
      name: "lore",
      transport: "http",
      url: "https://lore.test/mcp",
      visit_token: {
        audience: "lore",
        scopes: ["context:read", "context:write"],
      },
    };
    const updatedServer = {
      name: "lore",
      transport: "http",
      url: "https://lore.test/mcp",
      visit_token: {
        audience: "lore",
        scopes: ["context:read"],
      },
    };
    const postRes = await api.send(
      "POST",
      "/api/repos/acme/app/agent-definitions",
      { name: "general", mcp_servers: [createdServer] },
    );
    const putRes = await api.send(
      "PUT",
      "/api/repos/acme/app/agent-definitions/general",
      { mcp_servers: [updatedServer] },
    );
    const stored = await floor.get("general");

    expect({
      postStatus: postRes.statusCode,
      postServers: responseServers(postRes),
      putStatus: putRes.statusCode,
      putServers: responseServers(putRes),
      storedServers: firstVariantServers(stored),
    }).toEqual({
      postStatus: 200,
      postServers: [createdServer],
      putStatus: 200,
      putServers: [updatedServer],
      storedServers: [updatedServer],
    });
  });

  it("rejects with 400 invalid_agent and writes nothing when repo POST or PUT sets both visit_token and headers_secret", async () => {
    const api = createApiHarness(makePool());
    const conflictingServer = {
      name: "lore",
      transport: "http",
      url: "https://lore.test/mcp",
      headers_secret: "lore-auth",
      visit_token: {
        audience: "lore",
        scopes: ["context:read"],
      },
    };
    const postRes = await api.send(
      "POST",
      "/api/repos/acme/app/agent-definitions",
      { name: "general", mcp_servers: [conflictingServer] },
    );
    const putRes = await api.send(
      "PUT",
      "/api/repos/acme/app/agent-definitions/general",
      { mcp_servers: [conflictingServer] },
    );

    expect({
      postStatus: postRes.statusCode,
      postError: responseError(postRes),
      putStatus: putRes.statusCode,
      putError: responseError(putRes),
      floorPuts: floor.putCount(),
    }).toEqual({
      postStatus: 400,
      postError: "invalid_agent",
      putStatus: 400,
      putError: "invalid_agent",
      floorPuts: 0,
    });
  });

  it("accepts visit_token alone and rejects visit_token with headers_secret on PUT /api/agent-definitions/{name}", async () => {
    const api = createApiHarness(makePool());
    const validServer = {
      name: "lore",
      transport: "http",
      url: "https://lore.test/mcp",
      visit_token: {
        audience: "lore",
        scopes: ["context:read", "context:write"],
      },
    };
    const okRes = await api.send("PUT", "/api/agent-definitions/general", {
      mcp_servers: [validServer],
    });

    floor.resetPuts();
    const conflictRes = await api.send(
      "PUT",
      "/api/agent-definitions/general",
      {
        mcp_servers: [{ ...validServer, headers_secret: "lore-auth" }],
      },
    );
    const stored = await floor.get("general");

    expect({
      okStatus: okRes.statusCode,
      okServers: responseServers(okRes),
      conflictStatus: conflictRes.statusCode,
      conflictError: responseError(conflictRes),
      putsOnConflict: floor.putCount(),
      storedServers: stored?.body.settings.config?.mcp_servers,
    }).toEqual({
      okStatus: 200,
      okServers: [validServer],
      conflictStatus: 400,
      conflictError: "invalid_agent",
      putsOnConflict: 0,
      storedServers: [validServer],
    });
  });

  it("rejects a malformed visit_token with 400 invalid_agent on every save route and writes nothing", async () => {
    const api = createApiHarness(makePool());
    const base = {
      name: "lore",
      transport: "http",
      url: "https://lore.test/mcp",
    };
    const malformed: unknown[] = [
      { scopes: ["context:read"] },
      { audience: "", scopes: ["context:read"] },
      { audience: "lore" },
      { audience: "lore", scopes: "context:read" },
      { audience: "lore", scopes: [""] },
      { audience: 42, scopes: ["context:read"] },
      "lore",
      null,
    ];
    const statuses: Array<[number, string | undefined]> = [];

    for (const visit_token of malformed) {
      statuses.push(
        ...(await sendServerToSaveRoutes(api, { ...base, visit_token })),
      );
    }

    expect({ statuses, floorPuts: floor.putCount() }).toEqual({
      statuses: statuses.map(() => [400, "invalid_agent"]),
      floorPuts: 0,
    });
  });
});
