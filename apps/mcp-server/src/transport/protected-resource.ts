// The gateway as an OAuth protected resource (ADR-057, specs/mcp-gateway-sign-in): where a person's client learns to sign in. An /mcp refusal names the metadata document, and the document names lore-api as the authorization server (RFC 9728).

import type { IncomingMessage, ServerResponse } from "node:http";
import { extractBearer } from "@re-cinq/lore-shared/http/bearer.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

/** The gateway's own public address (the token's audience) and lore-api's public address (the issuer). */
export interface SignInAddresses {
  resource: string;
  issuer: string;
}

const METADATA_ROOT = "/.well-known/oauth-protected-resource";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
const ADDRESS_RULE =
  "must be an https address with no query or fragment (http only for localhost), and LORE_MCP_PUBLIC_URL and LORE_API_PUBLIC_URL are set together";

/** Both public addresses, or undefined when neither is set; one without the other, or an address `canonical` refuses, stops the gateway at start (FR-008). */
export function protectedResourceFrom(env: {
  LORE_MCP_PUBLIC_URL?: string;
  LORE_API_PUBLIC_URL?: string;
}): SignInAddresses | undefined {
  const resource = env.LORE_MCP_PUBLIC_URL?.trim();
  const issuer = env.LORE_API_PUBLIC_URL?.trim();

  if (!resource && !issuer) {
    return undefined;
  }

  return {
    resource: canonical(resource, "LORE_MCP_PUBLIC_URL"),
    issuer: canonical(issuer, "LORE_API_PUBLIC_URL"),
  };
}

/** Sign-in is offered in full mode only: an agent-mode gateway admits no person (ADR-057, FR-006). */
export function signInFor(
  serverMode: string | undefined,
  addresses: SignInAddresses | undefined,
): SignInAddresses | undefined {
  return serverMode === "agent" ? undefined : addresses;
}

// RFC 8707 / MCP canonical form: lower-case scheme and host (URL does that), no fragment, no trailing slash (FR-007).
function canonical(address: string | undefined, name: string): string {
  const url = URL.parse(address ?? "");

  enforceTrue(
    url !== null && acceptableAddress(url),
    Error,
    `${name} ${ADDRESS_RULE}`,
  );

  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function acceptableAddress(url: URL): boolean {
  return secureOrLocal(url) && !url.hash && !url.search;
}

function secureOrLocal(url: URL): boolean {
  return (
    url.protocol === "https:" ||
    (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname))
  );
}

/** Sets the challenge of a refused /mcp request (RFC 6750 section 3, RFC 9728 section 5.1), with invalid_token when a bearer was sent; sets nothing where people cannot sign in (FR-001, FR-002, FR-005). */
export function setSignInChallenge(
  res: ServerResponse,
  req: IncomingMessage,
  addresses: SignInAddresses | undefined,
): void {
  if (!addresses) {
    return;
  }
  const sentBearer = Boolean(extractBearer(req.headers.authorization));
  const error = sentBearer ? `error="invalid_token", ` : "";

  res.setHeader(
    "WWW-Authenticate",
    `Bearer ${error}resource_metadata="${metadataUrl(addresses)}"`,
  );
}

/** Serves the metadata at the path-inserted address and at the root (FR-003); returns whether the request was answered here. */
export function answeredProtectedResource(
  req: IncomingMessage,
  res: ServerResponse,
  addresses: SignInAddresses | undefined,
): boolean {
  if (!addresses || !isMetadataRequest(req, addresses)) {
    return false;
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(metadataDocument(addresses)));

  return true;
}

function isMetadataRequest(
  req: IncomingMessage,
  addresses: SignInAddresses,
): boolean {
  const path = (req.url ?? "").split("?")[0];
  const pathInserted = new URL(metadataUrl(addresses)).pathname;

  return (
    req.method === "GET" && (path === METADATA_ROOT || path === pathInserted)
  );
}

function metadataDocument(addresses: SignInAddresses) {
  return {
    resource: addresses.resource,
    authorization_servers: [addresses.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: ["offline_access"],
    resource_name: "Lore",
  };
}

/** The metadata document's address for the resource: the path-inserted form a client tries first (RFC 9728 section 3.1). */
function metadataUrl(addresses: SignInAddresses): string {
  const { origin, pathname } = new URL(addresses.resource);

  return `${origin}${METADATA_ROOT}${pathname === "/" ? "" : pathname}`;
}
