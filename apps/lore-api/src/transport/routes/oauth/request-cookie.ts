// The cookie that binds a client's sign-in to the browser that saw the consent page (ADR-057 section 5). It carries the request id, is HttpOnly and SameSite=Lax, so a form another site posts does not carry it, and is __Host- and Secure wherever lore-api is served over https.

import type { Request } from "@hapi/hapi";
import type { OAuthSettings } from "./oauth-settings.js";

const MAX_AGE_SECONDS = 600;

/** The Set-Cookie value that hands the browser the request id. */
export function requestIdCookie(
  settings: OAuthSettings,
  requestId: string,
): string {
  return `${nameFor(settings)}=${requestId}; ${attributes(settings, MAX_AGE_SECONDS)}`;
}

/** The Set-Cookie value that removes it once the client has its answer. */
export function clearedCookie(settings: OAuthSettings): string {
  return `${nameFor(settings)}=; ${attributes(settings, 0)}`;
}

/** The request id the browser sent back, or undefined. */
export function requestCookie(
  request: Request,
  settings: OAuthSettings,
): string | undefined {
  const prefix = `${nameFor(settings)}=`;
  const header = String(request.headers.cookie ?? "");

  return header
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
}

function nameFor(settings: OAuthSettings): string {
  return secure(settings) ? "__Host-lore-oauth" : "lore-oauth";
}

function attributes(settings: OAuthSettings, maxAge: number): string {
  const flags = ["Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`];

  return (secure(settings) ? [...flags, "Secure"] : flags).join("; ");
}

function secure(settings: OAuthSettings): boolean {
  return settings.issuer.startsWith("https:");
}
