// HTTP client of lore-api's pairing routes. `fetch` only, so the local MCP server and the VS Code extension share it.
import { enforceTrue } from "./enforce.js";

export interface Pairing {
  code: string;
  secret: string;
  expires_at: Date;
  pair_url: string | null;
}

export type ClaimResult =
  | { status: "pending" }
  | { status: "claimed"; token: string }
  | { status: "refused" };

export type WhoAmIResult =
  { status: "ok"; login: string } | { status: "unauthorized" };

const AVAILABLE_TIMEOUT_MS = 3000;
const REQUEST_TIMEOUT_MS = 10_000;

/** `true`/`false` when lore-api answered; `null` when nothing answered (timeout, refused), so the caller asks again. */
export async function pairingAvailable(
  apiUrl: string,
): Promise<boolean | null> {
  try {
    const res = await fetch(`${base(apiUrl)}/api/auth/pairings/available`, {
      signal: AbortSignal.timeout(AVAILABLE_TIMEOUT_MS),
    });

    if (!res.ok) {
      return false;
    }

    return (await readJson(res)).available === true;
  } catch {
    return null;
  }
}

export async function createPairing(
  apiUrl: string,
  clientKind: string,
): Promise<Pairing> {
  const res = await postJson(`${base(apiUrl)}/api/auth/pairings`, {
    client_kind: clientKind,
  });

  if (!res.ok) {
    throw new Error(`Pairing failed: HTTP ${res.status}`);
  }

  return parsePairingBody(await readJson(res));
}

/** `404` and network errors read as "not yet"; `401` means the pairing is over. */
export async function claimPairing(
  apiUrl: string,
  secret: string,
): Promise<ClaimResult> {
  try {
    const res = await postJson(`${base(apiUrl)}/api/auth/pairings/claim`, {
      secret,
    });

    return await claimResultFromResponse(res);
  } catch {
    return { status: "pending" };
  }
}

export async function whoAmI(
  apiUrl: string,
  token: string,
): Promise<WhoAmIResult> {
  const res = await fetch(`${base(apiUrl)}/api/auth/me`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (res.status === 401) {
    return { status: "unauthorized" };
  }

  if (!res.ok) {
    throw new Error(`Session check failed: HTTP ${res.status}`);
  }

  const { login } = await readJson(res);

  return { status: "ok", login: typeof login === "string" ? login : "" };
}

/** Ends the session in lore-api; never throws, `false` when it could not be ended. */
export async function endSession(
  apiUrl: string,
  token: string,
): Promise<boolean> {
  try {
    const res = await fetch(`${base(apiUrl)}/api/auth/logout`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    return res.ok;
  } catch {
    return false;
  }
}

/** The link to show: lore-api's `pair_url`, else the pairing page on the API's own address. */
export function pairPageUrl(
  apiUrl: string,
  pairing: Pick<Pairing, "code" | "pair_url">,
): string {
  return (
    pairing.pair_url ??
    `${base(apiUrl)}/auth/pair?code=${encodeURIComponent(pairing.code)}`
  );
}

function parsePairingBody(body: Record<string, unknown>): Pairing {
  const { code, secret, expires_at, pair_url } = body;

  enforceTrue(
    typeof code === "string" &&
      typeof secret === "string" &&
      typeof expires_at === "string",
    Error,
    "Pairing failed: unexpected answer from lore-api",
  );

  return {
    code,
    secret,
    expires_at: new Date(expires_at),
    pair_url: typeof pair_url === "string" ? pair_url : null,
  };
}

async function claimResultFromResponse(res: Response): Promise<ClaimResult> {
  if (res.status === 401) {
    return { status: "refused" };
  }

  if (!res.ok) {
    return { status: "pending" };
  }

  const { token } = await readJson(res);

  return typeof token === "string"
    ? { status: "claimed", token }
    : { status: "pending" };
}

function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    return asRecord(await res.json());
  } catch {
    return {};
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function base(apiUrl: string): string {
  return apiUrl.replace(/\/+$/, "");
}
