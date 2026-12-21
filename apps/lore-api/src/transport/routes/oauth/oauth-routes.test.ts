import { describe, it, expect, vi } from "vitest";
import type { Pool } from "pg";
import { serve } from "../auth/auth-test-server.js";
import { oauthRoutes } from "./oauth-routes.js";
import { oauthSettingsFrom, type OAuthSettings } from "./oauth-settings.js";

const SETTINGS: OAuthSettings = {
  issuer: "https://lore-api.example.com",
  resource: "https://lore-mcp.example.com/mcp",
};

function server(settings: OAuthSettings | null = SETTINGS) {
  const query = vi
    .fn()
    .mockResolvedValue({ rows: [{ createdAt: new Date(1_766_000_000_000) }] });
  const routes = oauthRoutes(() => ({ query }) as unknown as Pool, {
    settings: () => settings,
  });

  return { server: serve(routes), query };
}

function register(body: Record<string, unknown>, settings?: OAuthSettings) {
  const { server: app, query } = server(settings);

  return app
    .inject({ method: "POST", url: "/api/oauth/register", payload: body })
    .then((res) => ({ res, json: JSON.parse(res.payload), query }));
}

const CLAUDE_AI = "https://claude.ai/api/mcp/auth_callback";

describe("GET /.well-known/oauth-authorization-server", () => {
  it("advertises lore-api's endpoints, S256 PKCE, public clients and offline_access", async () => {
    const res = await server().server.inject(
      "/.well-known/oauth-authorization-server",
    );

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 200,
      body: {
        issuer: "https://lore-api.example.com",
        authorization_endpoint:
          "https://lore-api.example.com/api/oauth/authorize",
        token_endpoint: "https://lore-api.example.com/api/oauth/token",
        registration_endpoint:
          "https://lore-api.example.com/api/oauth/register",
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        scopes_supported: ["offline_access"],
      },
    });
  });

  it("answers 404 for the metadata and for registration when the gateway's public address is not set", async () => {
    const { server: app, query } = server(null);
    const [metadata, registration] = await Promise.all([
      app.inject("/.well-known/oauth-authorization-server"),
      app.inject({
        method: "POST",
        url: "/api/oauth/register",
        payload: { redirect_uris: [CLAUDE_AI] },
      }),
    ]);

    expect([metadata.statusCode, registration.statusCode]).toEqual([404, 404]);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("POST /api/oauth/register", () => {
  it.each([
    CLAUDE_AI,
    "http://localhost:53123/callback",
    "http://127.0.0.1:8765/callback",
    "http://localhost/callback",
  ])("registers a public client that returns to %s", async (redirect) => {
    const { res, json, query } = await register({
      client_name: "Claude",
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });

    expect({ status: res.statusCode, ...json, client_id: "x" }).toEqual({
      status: 201,
      client_id: "x",
      client_id_issued_at: 1_766_000_000,
      client_name: "Claude",
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });
    expect(json.client_id).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(query.mock.calls.at(-1)?.[1]).toEqual([
      json.client_id,
      "Claude",
      [redirect],
    ]);
  });

  it.each([
    "https://evil.example/api/mcp/auth_callback",
    "https://claude.ai/api/mcp/auth_callback/",
    "https://claude.ai/api/mcp/auth_callback?x=1",
    "http://claude.ai/api/mcp/auth_callback",
    "http://localhost:53123/other",
    "http://localhost.evil.example:53123/callback",
    "https://localhost:53123/callback",
    "http://[::1]:53123/callback",
    "not a url",
  ])("refuses a client that returns to %s", async (redirect) => {
    const { res, json, query } = await register({
      redirect_uris: [CLAUDE_AI, redirect],
    });

    expect({ status: res.statusCode, error: json.error }).toEqual({
      status: 400,
      error: "invalid_redirect_uri",
    });
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    [{ redirect_uris: [] }, "invalid_redirect_uri"],
    [
      {
        redirect_uris: [CLAUDE_AI],
        token_endpoint_auth_method: "client_secret_post",
      },
      "invalid_client_metadata",
    ],
    [
      { redirect_uris: [CLAUDE_AI], grant_types: ["client_credentials"] },
      "invalid_client_metadata",
    ],
    [
      { redirect_uris: [CLAUDE_AI], response_types: ["token"] },
      "invalid_client_metadata",
    ],
    [
      { redirect_uris: [CLAUDE_AI], client_name: "x".repeat(101) },
      "invalid_client_metadata",
    ],
  ])("refuses %o with %s and stores nothing", async (body, error) => {
    const { res, json, query } = await register(body);

    expect({ status: res.statusCode, error: json.error }).toEqual({
      status: 400,
      error,
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("registers a client that names only its redirect as a public client for the code and refresh grants", async () => {
    const { res, json } = await register({ redirect_uris: [CLAUDE_AI] });

    expect({
      status: res.statusCode,
      client_name: json.client_name,
      token_endpoint_auth_method: json.token_endpoint_auth_method,
      grant_types: json.grant_types,
      response_types: json.response_types,
    }).toEqual({
      status: 201,
      client_name: "Unnamed client",
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });
  });
});

describe("oauthSettingsFrom", () => {
  it("takes lore-api's own address as the issuer and the gateway's public address as the one resource", () => {
    expect(
      oauthSettingsFrom({
        LORE_API_URL: "https://lore-api.example.com/",
        LORE_MCP_PUBLIC_URL: "https://Lore-MCP.example.com/mcp/",
      }),
    ).toEqual(SETTINGS);
  });

  it.each([
    { LORE_API_URL: "https://lore-api.example.com" },
    { LORE_MCP_PUBLIC_URL: "https://lore-mcp.example.com/mcp" },
  ])("offers no sign-in without both addresses (%o)", (env) => {
    expect(oauthSettingsFrom(env)).toBeNull();
  });
});
