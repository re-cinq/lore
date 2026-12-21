import { z } from "zod";
import { redirectUriAllowed } from "../../../work/oauth/redirects.js";

/** RFC 8414 authorization server metadata, as lore-api serves it for the MCP gateway (ADR-057). */
export const AuthorizationServerMetadataSchema = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  registration_endpoint: z.string(),
  response_types_supported: z.array(z.string()),
  grant_types_supported: z.array(z.string()),
  code_challenge_methods_supported: z.array(z.string()),
  token_endpoint_auth_methods_supported: z.array(z.string()),
  scopes_supported: z.array(z.string()),
});

const GRANTS = ["authorization_code", "refresh_token"] as const;

/** RFC 7591 client metadata lore-api takes; any other field a client sends is ignored. */
export const ClientMetadataBody = z.object({
  redirect_uris: z.array(z.string().refine(redirectUriAllowed)).min(1).max(10),
  client_name: z.string().max(100).default("Unnamed client"),
  token_endpoint_auth_method: z.literal("none").optional(),
  grant_types: z.array(z.enum(GRANTS)).optional(),
  response_types: z.array(z.literal("code")).optional(),
});

/** RFC 7591 section 3.2.1: the registered client, as stored. */
export const RegisteredClientSchema = z.object({
  client_id: z.string(),
  client_id_issued_at: z.number().int(),
  client_name: z.string(),
  redirect_uris: z.array(z.string()),
  token_endpoint_auth_method: z.literal("none"),
  grant_types: z.array(z.enum(GRANTS)),
  response_types: z.array(z.literal("code")),
});

/** RFC 7591 section 3.2.2: a refused registration. */
export const RegistrationErrorSchema = z.object({
  error: z.enum(["invalid_redirect_uri", "invalid_client_metadata"]),
  error_description: z.string(),
});

/** The consent page's form: the request it shows and the person's answer. */
export const ConsentAnswer = z.object({
  request: z.string().min(1),
  decision: z.enum(["approve", "deny"]),
});

/** The form a client posts to the token endpoint (RFC 6749 sections 4.1.3 and 6, RFC 8707); which fields count depends on the grant type. */
export const TokenRequestBody = z.object({
  grant_type: z.string(),
  client_id: z.string().optional(),
  code: z.string().optional(),
  redirect_uri: z.string().optional(),
  code_verifier: z.string().optional(),
  refresh_token: z.string().optional(),
  resource: z.string().optional(),
  scope: z.string().optional(),
  subject_token: z.string().optional(),
  subject_token_type: z.string().optional(),
});

/** RFC 6749 section 5.1: the tokens a client receives; RFC 8693 section 2.2.1: the token the gateway receives in exchange, with no refresh token. */
export const TokenResponseSchema = z.object({
  access_token: z.string(),
  token_type: z.literal("Bearer"),
  expires_in: z.number().int(),
  refresh_token: z.string().optional(),
  scope: z.literal("offline_access").optional(),
  issued_token_type: z.string().optional(),
});

/** RFC 6749 section 5.2: a refused token request. */
export const TokenErrorSchema = z.object({
  error: z.enum([
    "invalid_request",
    "invalid_client",
    "invalid_grant",
    "invalid_target",
    "unsupported_grant_type",
  ]),
  error_description: z.string().optional(),
});
