// The MCP gateway's sign-in, lore-api's side (ADR-057): the authorization server metadata (RFC 8414) and client registration (RFC 7591). Both answer 404 where the gateway's public address is not set.

import type { Request, ResponseToolkit, ServerRoute } from "@hapi/hapi";
import type { Pool } from "pg";
import type { ZodError } from "zod";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { zodResponse } from "../../http/zod-response.js";
import { DB_UNAVAILABLE } from "../common-schemas.js";
import { registerClient } from "../../../work/oauth/oauth-clients.js";
import { oauthSettingsFrom, type OAuthSettings } from "./oauth-settings.js";
import { authorizeRoutes, type AuthorizeDeps } from "./authorize-routes.js";
import { githubReturnRoute } from "./github-return-route.js";
import { pgOAuthGrants } from "./pg-grants.js";
import { tokenRoute, type TokenDeps } from "./token-route.js";
import type { OAuthGrants } from "../../../work/oauth/grants.js";
import { oauthConfigFrom, type OAuthConfig } from "../auth/oauth-config.js";
import { poolOf } from "../auth/auth-deps.js";
import {
  pgLoginHandoffs,
  type LoginHandoffs,
} from "../../../work/auth/login-handoffs.js";
import {
  pgOAuthAuthorizations,
  type OAuthAuthorizations,
} from "../../../work/oauth/authorizations.js";
import {
  AuthorizationServerMetadataSchema,
  ClientMetadataBody,
  RegisteredClientSchema,
} from "./oauth-schemas.js";

export interface OAuthDeps {
  settings: () => OAuthSettings | null;
  config: () => OAuthConfig | null;
  handoffs: LoginHandoffs;
  authorizations: OAuthAuthorizations;
  grants: OAuthGrants;
}

const NOT_OFFERED = "the MCP gateway's sign-in is not set up";

/** The sign-in's routes; production reads the environment and the database, a test hands in what it needs, and the auth routes hand in their handoff store and GitHub settings so the GitHub sign-in is the same one. */
export function oauthRoutes(
  getPool: () => Pool | null,
  given: Partial<OAuthDeps> = {},
): ServerRoute[] {
  const deps = { ...productionDeps(getPool), ...given };

  return [
    metadataRoute(deps),
    registerRoute(getPool, deps),
    ...signInRoutes({ ...deps, getPool, settings: () => offered(deps) }),
  ];
}

function signInRoutes(deps: AuthorizeDeps & TokenDeps): ServerRoute[] {
  return [...authorizeRoutes(deps), githubReturnRoute(deps), tokenRoute(deps)];
}

function productionDeps(getPool: () => Pool | null): OAuthDeps {
  return {
    settings: () => oauthSettingsFrom(process.env),
    config: () => oauthConfigFrom(process.env),
    handoffs: pgLoginHandoffs(() => poolOf(getPool)),
    authorizations: pgOAuthAuthorizations(() => poolOf(getPool)),
    grants: pgOAuthGrants(() => poolOf(getPool)),
  };
}

function metadataRoute(deps: OAuthDeps): ServerRoute {
  return {
    method: "GET",
    path: "/.well-known/oauth-authorization-server",
    options: zodResponse(
      { auth: false as const },
      AuthorizationServerMetadataSchema,
      {
        name: "OAuthAuthorizationServerMetadata",
        description:
          "Where a client of the MCP gateway signs a person in (RFC 8414)",
        errors: [404],
      },
    ),
    handler: () => metadataOf(offered(deps).issuer),
  };
}

const REGISTER_OPTIONS = zodResponse(
  { auth: false as const },
  RegisteredClientSchema,
  {
    name: "OAuthClientRegistration",
    status: 201,
    description: "A client of the MCP gateway registers itself (RFC 7591)",
    errors: [400, 404],
  },
);

function registerRoute(
  getPool: () => Pool | null,
  deps: OAuthDeps,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/oauth/register",
    options: REGISTER_OPTIONS,
    handler: (request, h) => {
      offered(deps);
      const pool = getPool();

      enforceTrue(pool, apiError(503), DB_UNAVAILABLE);

      return register(pool, request, h);
    },
  };
}

/** The settings, or 404 where the gateway's public address is not set. */
function offered(deps: OAuthDeps): OAuthSettings {
  const settings = deps.settings();

  enforceTrue(settings, apiError(404), NOT_OFFERED);

  return settings;
}

function metadataOf(issuer: string) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/api/oauth/authorize`,
    token_endpoint: `${issuer}/api/oauth/token`,
    registration_endpoint: `${issuer}/api/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["offline_access"],
  };
}

async function register(pool: Pool, request: Request, h: ResponseToolkit) {
  const parsed = ClientMetadataBody.safeParse(request.payload);

  if (!parsed.success) {
    return refused(h, refusalOf(parsed.error));
  }
  const { client_name: name, redirect_uris: redirects } = parsed.data;
  const client = await registerClient(pool, { name, redirectUris: redirects });

  return h.response(registeredBody(client, name, redirects)).code(201);
}

/** A fault in the redirect addresses is invalid_redirect_uri; any other is invalid_client_metadata (RFC 7591 section 3.2.2). */
function refusalOf(error: ZodError) {
  const fields = error.issues.map((issue) => issue.path[0]);

  return fields.includes("redirect_uris")
    ? "invalid_redirect_uri"
    : "invalid_client_metadata";
}

function refused(
  h: ResponseToolkit,
  error: "invalid_redirect_uri" | "invalid_client_metadata",
) {
  const description =
    error === "invalid_redirect_uri"
      ? "a redirect address is not claude.ai's callback or a loopback /callback"
      : "a public client for the authorization_code and refresh_token grants only";

  return h.response({ error, error_description: description }).code(400);
}

function registeredBody(
  client: { clientId: string; createdAt: Date },
  name: string,
  redirects: string[],
) {
  return {
    client_id: client.clientId,
    client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
    client_name: name,
    redirect_uris: redirects,
    token_endpoint_auth_method: "none" as const,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  };
}
