import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startHttpGateway } from "./http-transport.js";
import { gatewayModeOf } from "./build-mcp-server.js";
import { asGatewayItself, peopleApiToken } from "./gateway-own-token.js";

const STATIC_TOKEN = "gateway-static-token";
const GATEWAY_OWN = "the-gateway-own-token";
const SIGN_IN = {
  resource: "http://localhost/mcp",
  issuer: "http://localhost:3001",
};
const LAPTOP_TOOLS = [
  "lore_list_tests",
  "lore_run_test",
  "lore_sign_in",
  "lore_sign_out",
  "lore_update",
];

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
  bearers: string[];
}

async function fakeApi(): Promise<FakeApi> {
  const bearers: string[] = [];
  const api = createServer((req, res) => {
    void bodyOf(req).then((body) => {
      const answer = answerOf(req, body, bearers);

      res.writeHead(answer ? 200 : 400, { "content-type": "application/json" });
      res.end(JSON.stringify(answer ?? { error: "invalid_grant" }));
    });
  });

  servers.push(api);
  await new Promise((resolve) =>
    api.listen(0, "127.0.0.1", () => resolve(undefined)),
  );

  return {
    url: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
    bearers,
  };
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];

  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks).toString("utf8");
}

function answerOf(
  req: IncomingMessage,
  body: string,
  bearers: string[],
): unknown {
  const path = (req.url ?? "").split("?")[0];
  const auth = req.headers.authorization ?? "";

  if (path === "/api/oauth/token") {
    const subject = new URLSearchParams(body).get("subject_token");
    const trusted = auth === `Bearer ${GATEWAY_OWN}`;

    return trusted && subject === "person-token"
      ? { access_token: "lore-exchanged", expires_in: 900 }
      : undefined;
  }
  bearers.push(auth);

  return { repos: [], total: 0 };
}

function peopleGateway(apiUrl: string): string {
  vi.stubEnv("LORE_API_URL", apiUrl);
  vi.stubEnv("LORE_GATEWAY_TOKEN", GATEWAY_OWN);
  vi.stubEnv("LORE_INGEST_TOKEN", "the-install-shared-token");
  const gateway = startHttpGateway({
    port: 0,
    serverMode: "people",
    authToken: STATIC_TOKEN,
    floorApiUrl: apiUrl,
    signIn: SIGN_IN,
  });

  servers.push(gateway);

  return `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/mcp`;
}

async function statusFor(url: string, bearer: string): Promise<number> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(5000),
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "probe", version: "1" },
      },
    }),
  });

  return res.status;
}

async function personClient(url: string): Promise<Client> {
  const client = new Client({ name: "person", version: "1" });

  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: "Bearer person-token" } },
    }),
  );

  return client;
}

describe("a gateway in people mode", () => {
  it("admits only a signed-in person: the static token, a visit's gateway token and an unknown bearer are refused", async () => {
    const url = peopleGateway((await fakeApi()).url);
    const statuses = await Promise.all(
      [STATIC_TOKEN, "eyJ.visit.token", "someone-else"].map((bearer) =>
        statusFor(url, bearer),
      ),
    );

    expect({
      refused: statuses,
      person: await statusFor(url, "person-token"),
    }).toEqual({ refused: [401, 401, 401], person: 200 });
  });

  it("offers the agent tool set and none of a laptop's tools", async () => {
    const client = await personClient(peopleGateway((await fakeApi()).url));
    const names = (await client.listTools()).tools.map((tool) => tool.name);

    expect({
      laptop: LAPTOP_TOOLS.filter((name) => names.includes(name)),
      repos: names.includes("lore_list_repos"),
    }).toEqual({ laptop: [], repos: true });
  });

  it("sends lore-api the person's exchanged token and never the install's shared token", async () => {
    const api = await fakeApi();
    const client = await personClient(peopleGateway(api.url));

    await client.callTool({ name: "lore_list_repos", arguments: {} });

    expect({
      sent: api.bearers,
      unowned: peopleApiToken(),
      own: asGatewayItself(peopleApiToken),
    }).toEqual({
      sent: ["Bearer lore-exchanged"],
      unowned: undefined,
      own: GATEWAY_OWN,
    });
  });

  it("refuses to start without the addresses people sign in at", () => {
    vi.stubEnv("LORE_API_URL", "http://127.0.0.1:9");
    vi.stubEnv("LORE_GATEWAY_TOKEN", GATEWAY_OWN);

    expect(() =>
      startHttpGateway({
        port: 0,
        serverMode: "people",
        authToken: STATIC_TOKEN,
      }),
    ).toThrow(/LORE_MCP_SERVER_MODE=people needs LORE_MCP_PUBLIC_URL/);
  });

  it("reads the mode from LORE_MCP_SERVER_MODE, and anything else as full", () => {
    expect(
      ["people", "agent", "full", "", undefined].map(gatewayModeOf),
    ).toEqual(["people", "agent", "full", "full", "full"]);
  });
});
