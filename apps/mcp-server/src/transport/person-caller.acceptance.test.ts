import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startHttpGateway } from "./http-transport.js";

const STATIC_TOKEN = "gateway-static-token";
const GATEWAY_OWN = "the-gateway-own-token";

const servers: Server[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    servers.splice(0).map((s) => {
      s.closeAllConnections();

      return new Promise((resolve) => s.close(() => resolve(undefined)));
    }),
  );
});

interface FakeApi {
  url: string;
  repoBearers: string[];
}

async function fakeApi(): Promise<FakeApi> {
  const repoBearers: string[] = [];
  const api = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const path = (req.url ?? "").split("?")[0];
      const body = answerOf(path, repoBearers, req.headers.authorization ?? "");

      res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify(body ?? { error: "not found" }));
    });
  });

  servers.push(api);
  await new Promise((resolve) =>
    api.listen(0, "127.0.0.1", () => resolve(undefined)),
  );

  return {
    url: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
    repoBearers,
  };
}

function answerOf(path: string, bearers: string[], auth: string): unknown {
  if (path === "/api/oauth/token") {
    return auth === `Bearer ${GATEWAY_OWN}`
      ? { access_token: "lore-exchanged", expires_in: 900 }
      : undefined;
  }

  if (path === "/api/auth/pairings/available") {
    return { available: true };
  }

  if (path.startsWith("/api/repos")) {
    bearers.push(auth);

    return { repos: [], total: 0 };
  }

  return undefined;
}

function gatewayFor(apiUrl: string): string {
  vi.stubEnv("LORE_API_URL", apiUrl);
  vi.stubEnv("LORE_GATEWAY_TOKEN", GATEWAY_OWN);
  const gateway = startHttpGateway({
    port: 0,
    authToken: STATIC_TOKEN,
    signIn: {
      resource: "http://localhost/mcp",
      issuer: "http://localhost:3001",
    },
  });

  servers.push(gateway);

  return `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/mcp`;
}

describe("a signed-in person at a full-mode gateway", () => {
  it("runs a Lore tool with the exchanged token, not stopped by the laptop's pairing sign-in", async () => {
    const api = await fakeApi();
    const client = new Client({ name: "person", version: "1" });

    await client.connect(
      new StreamableHTTPClientTransport(new URL(gatewayFor(api.url)), {
        requestInit: { headers: { authorization: "Bearer person-token" } },
      }),
    );
    const reply = await client.callTool({
      name: "lore_list_repos",
      arguments: {},
    });

    expect({
      text: JSON.stringify(reply.content).includes("Not signed in"),
      bearers: api.repoBearers,
    }).toEqual({ text: false, bearers: ["Bearer lore-exchanged"] });
  });

  it("is listed the people tools only, while the static token's caller keeps every tool of the gateway", async () => {
    const url = gatewayFor((await fakeApi()).url);
    const [person, operator] = await Promise.all(
      ["person-token", STATIC_TOKEN].map((bearer) =>
        toolsListedTo(url, bearer),
      ),
    );

    expect({
      person: WRITING.filter((name) => person.includes(name)),
      personPlans: person.includes("lore_plan_read"),
      operator: WRITING.filter((name) => operator.includes(name)),
    }).toEqual({ person: [], personPlans: true, operator: WRITING });
  });
});

const WRITING = ["lore_write_memory", "lore_onboard_repo"];

async function toolsListedTo(url: string, bearer: string): Promise<string[]> {
  const client = new Client({ name: "caller", version: "1" });

  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${bearer}` } },
    }),
  );

  return (await client.listTools()).tools.map((tool) => tool.name);
}
