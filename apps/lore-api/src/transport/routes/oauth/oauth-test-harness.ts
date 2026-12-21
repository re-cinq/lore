// The sign-in of a client of the MCP gateway, end to end inside lore-api, for the OAuth route tests: a registered client, the consent page, a fake GitHub, the callback, and in-memory stores on one clock.

import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { callbackRoute } from "../auth/callback.js";
import { serve, testDeps } from "../auth/auth-test-server.js";
import { memoryOAuthAuthorizations } from "../../../work/oauth/memory-authorizations.js";
import { memoryOAuthGrants } from "../../../work/oauth/memory-grants.js";
import { oauthRoutes, type OAuthDeps } from "./oauth-routes.js";
import type { OAuthSettings } from "./oauth-settings.js";

export const RESOURCE = "https://lore-mcp.example.com/mcp";
export const REDIRECT = "http://localhost:5555/callback";
export const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
export const CHALLENGE = createHash("sha256")
  .update(VERIFIER)
  .digest("base64url");
export const COOKIE = "__Host-lore-oauth";
export const HOUR_MS = 60 * 60 * 1000;

interface HarnessOptions {
  orgRole?: "member" | null;
  offered?: boolean;
}

const SETTINGS = { issuer: "https://lore-api.example", resource: RESOURCE };
const KNOWN_CLIENT = {
  name: "Claude <Code>",
  redirectUris: ["http://localhost:4444/callback"],
};

export function harness({
  orgRole = "member",
  offered = true,
}: HarnessOptions = {}) {
  const deps = testDeps({ github: { fetchOrgRole: async () => orgRole } });
  const clock = { at: Date.now() };
  const now = () => clock.at;
  const grants = memoryOAuthGrants({ now, sessionMs: 8 * HOUR_MS });
  const stores = { authorizations: memoryOAuthAuthorizations({ now }), grants };
  const settings = { ...SETTINGS };
  const server = serve([
    callbackRoute(deps),
    ...signInRoutes(deps, stores, offered ? settings : null),
  ]);
  const advance = (ms: number) => (clock.at += ms);

  return { server, deps, grants, advance, settings };
}

type Deps = ReturnType<typeof testDeps>;

function signInRoutes(
  deps: Deps,
  stores: Pick<OAuthDeps, "authorizations" | "grants">,
  settings: OAuthSettings | null,
) {
  const pool = clientsPool(deps.query);

  return oauthRoutes(() => pool, {
    settings: () => settings,
    config: deps.config,
    handoffs: deps.handoffs,
    ...stores,
  });
}

/** A pool that knows two registered clients, client-1 and client-2, and nothing else. */
function clientsPool(query: Deps["query"]): Pool {
  query.mockImplementation(async (sql: string, params: unknown[]) => ({
    rows:
      sql.includes("lore.oauth_clients") &&
      ["client-1", "client-2"].includes(params[0] as string)
        ? [KNOWN_CLIENT]
        : [],
  }));

  return { query } as unknown as Pool;
}

export function authorizeUrl(
  overrides: Record<string, string | undefined> = {},
) {
  const params: Record<string, string | undefined> = {
    client_id: "client-1",
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: RESOURCE,
    state: "xyz",
    ...overrides,
  };
  const query = new URLSearchParams(
    Object.entries(params).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );

  return `/api/oauth/authorize?${query}`;
}

export type Server = ReturnType<typeof harness>["server"];

export async function openConsent(server: Server, url = authorizeUrl()) {
  const res = await server.inject(url);
  const requestId = /name="request" value="([^"]+)"/.exec(res.payload)?.[1];

  return { res, requestId, cookie: `${COOKIE}=${requestId}` };
}

export function answer(
  server: Server,
  requestId: string | undefined,
  decision: string,
  cookie?: string,
) {
  return server.inject({
    method: "POST",
    url: "/api/oauth/authorize",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(cookie ? { cookie } : {}),
    },
    payload: `request=${requestId}&decision=${decision}`,
  });
}

export async function signInThroughGithub(server: Server) {
  const { toGithub, githubReturn, cookie } = await returnFromGithub(server);
  const toClient = await server.inject({
    url: `${githubReturn.pathname}${githubReturn.search}`,
    headers: { cookie },
  });

  return { toGithub, githubReturn, toClient };
}

/** A sign-in up to GitHub's return: approved, signed in at GitHub, and not yet back at the client. */
export async function returnFromGithub(server: Server) {
  const { requestId, cookie } = await openConsent(server);
  const toGithub = await answer(server, requestId, "approve", cookie);
  const state = new URL(toGithub.headers.location as string).searchParams.get(
    "state",
  );
  const callback = await server.inject(
    `/api/auth/callback?code=gh-code&state=${state}`,
  );
  const githubReturn = new URL(callback.headers.location as string);

  return { requestId, cookie, toGithub, githubReturn };
}

export type Fields = Record<string, string | undefined>;

export async function tokenRequest(
  server: Server,
  fields: Fields,
  headers: Record<string, string> = {},
) {
  const res = await server.inject({
    method: "POST",
    url: "/api/oauth/token",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    payload: formOf(fields),
  });

  return { ...res, json: () => JSON.parse(res.payload) };
}

function formOf(fields: Fields): string {
  return new URLSearchParams(
    Object.entries(fields).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  ).toString();
}

export async function signedInCode(server: Server): Promise<string> {
  const { toClient } = await signInThroughGithub(server);

  return new URL(toClient.headers.location as string).searchParams.get(
    "code",
  ) as string;
}

export const codeFields = (code: string, overrides: Fields = {}): Fields => ({
  grant_type: "authorization_code",
  code,
  client_id: "client-1",
  redirect_uri: REDIRECT,
  code_verifier: VERIFIER,
  resource: RESOURCE,
  ...overrides,
});

export const refreshFields = (refreshToken: string): Fields => ({
  grant_type: "refresh_token",
  refresh_token: refreshToken,
  client_id: "client-1",
  resource: RESOURCE,
});

export async function tokensOf(server: Server) {
  const res = await tokenRequest(
    server,
    codeFields(await signedInCode(server)),
  );

  return res.json() as { access_token: string; refresh_token: string };
}
