// Whether lore-api offers the MCP gateway's sign-in (ADR-057): only with the gateway's public address, the one resource it issues tokens for, and its own public address, the issuer.

export interface OAuthSettings {
  issuer: string;
  resource: string;
}

/** lore-api's LORE_API_URL is the issuer, as it is GitHub's callback host (ADR-053); LORE_MCP_PUBLIC_URL is the resource, written as the gateway writes it. Null, and no sign-in, unless both are set. */
export function oauthSettingsFrom(env: {
  LORE_API_URL?: string;
  LORE_MCP_PUBLIC_URL?: string;
}): OAuthSettings | null {
  const issuer = canonicalAddress(env.LORE_API_URL);
  const resource = canonicalAddress(env.LORE_MCP_PUBLIC_URL);

  return issuer && resource ? { issuer, resource } : null;
}

// URL lower-cases the scheme and host; the gateway writes its address the same way, with no trailing slash (specs/mcp-gateway-sign-in FR-007).
export function canonicalAddress(value: string | undefined): string | null {
  const url = URL.parse(value?.trim() ?? "");

  return url && `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}
