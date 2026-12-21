import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { startHttpGateway } from "./http-transport.js";
import { protectedResourceFrom } from "./protected-resource.js";

const TEST_TIMEOUT_MS = 5000;
const STATIC_TOKEN = "gateway-test-token";

let server: Server | undefined;

beforeEach(() => {
  vi.stubEnv("LORE_API_URL", "http://127.0.0.1:9");
  vi.stubEnv("LORE_GATEWAY_TOKEN", "the-gateway-own-token");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  const running = server;

  server = undefined;
  await new Promise((resolve) =>
    running ? running.close(() => resolve(undefined)) : resolve(undefined),
  );
});

function start(opts: Partial<Parameters<typeof startHttpGateway>[0]>): string {
  server = startHttpGateway({ port: 0, authToken: STATIC_TOKEN, ...opts });
  const { port } = server.address() as AddressInfo;

  return `http://127.0.0.1:${port}`;
}

function request(
  base: string,
  path: string,
  init: { method?: string; bearer?: string } = {},
) {
  const headers: Record<string, string> = init.bearer
    ? { Authorization: `Bearer ${init.bearer}` }
    : {};

  return fetch(`${base}${path}`, {
    method: init.method ?? "GET",
    headers,
    signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
  });
}

const RESOURCE = "https://lore-mcp.example.com/mcp";
const ISSUER = "https://lore-api.example.com";
const signIn = { resource: RESOURCE, issuer: ISSUER };
const METADATA_URL =
  "https://lore-mcp.example.com/.well-known/oauth-protected-resource/mcp";

describe("a gateway people can sign in to", () => {
  it("answers an /mcp request with no bearer 401 naming its resource metadata", async () => {
    const res = await request(start({ signIn }), "/mcp", { method: "POST" });

    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${METADATA_URL}"`,
    );
  });

  it("answers an /mcp request with a bearer it does not admit 401 invalid_token naming its resource metadata", async () => {
    const res = await request(start({ signIn }), "/mcp", {
      method: "POST",
      bearer: "not-a-token-it-knows",
    });

    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer error="invalid_token", resource_metadata="${METADATA_URL}"`,
    );
  });

  it.each([
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-protected-resource",
  ])("serves its metadata at %s to a caller with no bearer", async (path) => {
    const res = await request(start({ signIn }), path);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual({
      resource: RESOURCE,
      authorization_servers: [ISSUER],
      bearer_methods_supported: ["header"],
      scopes_supported: ["offline_access"],
      resource_name: "Lore",
    });
  });

  it("keeps /healthz and /skills open, 404s any other path, and admits the static token on /mcp", async () => {
    const base = start({ signIn });
    const statuses = await Promise.all([
      request(base, "/healthz"),
      request(base, "/skills/settings.json"),
      request(base, "/.well-known/other"),
      request(base, "/mcp", { bearer: STATIC_TOKEN }),
    ]);

    expect(statuses.map((res) => res.status)).toEqual([200, 200, 404, 400]);
  });
});

describe("a gateway that offers no sign-in", () => {
  it("answers 401 with no WWW-Authenticate and 404s the metadata when no address is set", async () => {
    const base = start({});
    const [mcp, metadata] = await Promise.all([
      request(base, "/mcp", { method: "POST" }),
      request(base, "/.well-known/oauth-protected-resource"),
    ]);

    expect(mcp.status).toBe(401);
    expect(mcp.headers.get("www-authenticate")).toBeNull();
    expect(metadata.status).toBe(404);
  });

  it("offers no sign-in in agent mode even when both addresses are set", async () => {
    const base = start({
      serverMode: "agent",
      floorApiUrl: "http://floor.test",
      signIn,
    });
    const [mcp, metadata] = await Promise.all([
      request(base, "/mcp", { method: "POST" }),
      request(base, "/.well-known/oauth-protected-resource"),
    ]);

    expect(mcp.headers.get("www-authenticate")).toBeNull();
    expect(metadata.status).toBe(404);
  });
});

describe("protectedResourceFrom", () => {
  it("writes both addresses in canonical form: lower-case host, no trailing slash", () => {
    expect(
      protectedResourceFrom({
        LORE_MCP_PUBLIC_URL: "https://Lore-MCP.Example.com/mcp/",
        LORE_API_PUBLIC_URL: "https://lore-api.example.com/",
      }),
    ).toEqual(signIn);
  });

  it("takes http for localhost and 127.0.0.1", () => {
    expect(
      protectedResourceFrom({
        LORE_MCP_PUBLIC_URL: "http://localhost:8090/mcp",
        LORE_API_PUBLIC_URL: "http://127.0.0.1:3001",
      }),
    ).toEqual({
      resource: "http://localhost:8090/mcp",
      issuer: "http://127.0.0.1:3001",
    });
  });

  it.each([
    [{ LORE_MCP_PUBLIC_URL: RESOURCE }, "LORE_API_PUBLIC_URL"],
    [{ LORE_API_PUBLIC_URL: ISSUER }, "LORE_MCP_PUBLIC_URL"],
    [
      {
        LORE_MCP_PUBLIC_URL: "http://lore-mcp.example.com/mcp",
        LORE_API_PUBLIC_URL: ISSUER,
      },
      "LORE_MCP_PUBLIC_URL",
    ],
    [
      { LORE_MCP_PUBLIC_URL: `${RESOURCE}#x`, LORE_API_PUBLIC_URL: ISSUER },
      "LORE_MCP_PUBLIC_URL",
    ],
    [
      { LORE_MCP_PUBLIC_URL: RESOURCE, LORE_API_PUBLIC_URL: "not a url" },
      "LORE_API_PUBLIC_URL",
    ],
  ])("refuses %o, naming %s", (env, name) => {
    expect(() => protectedResourceFrom(env)).toThrow(name);
  });
});
