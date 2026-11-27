// Pairing sign-in for the VS Code extension: the session lives in SecretStorage, never in settings or git config.

import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { resolveCredentialField } from "./decoration-math.js";
import { gitConfigGlobal, unsetGitConfigGlobal } from "./repo.js";

export interface SecretStoragePort {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

export interface ConfigPort {
  get<T = string>(section: string): T | undefined;
  update(
    section: string,
    value: unknown,
    configurationTarget?: boolean,
  ): PromiseLike<void>;
}

export interface PairingPrompt {
  code: string;
  url: string;
}

export interface AuthDeps {
  secrets: SecretStoragePort;
  config: ConfigPort;
}

export interface SignInDeps extends AuthDeps {
  showPairing?: (prompt: PairingPrompt) => PromiseLike<void> | void;
  pollIntervalMs?: number;
}

export interface Credentials {
  apiUrl: string;
  token: string;
}

const SESSION_KEY = "lore.session";

export async function resolveCredentials(
  deps: AuthDeps,
): Promise<Credentials | null> {
  const apiUrl = apiUrlOf(deps);

  if (!apiUrl) {
    return null;
  }

  if (await pairingOn(apiUrl)) {
    const token = await deps.secrets.get(SESSION_KEY);

    return token ? { apiUrl, token } : null;
  }
  const token = resolveCredentialField(
    deps.config.get<string>("token"),
    gitConfigGlobal("lore.ingest-token"),
  );

  return token ? { apiUrl, token } : null;
}

const DEFAULT_POLL_MS = 2000;

export async function signIn(deps: SignInDeps): Promise<void> {
  const apiUrl = await requirePairingApiUrl(deps);
  const created = await requestPairing(apiUrl);

  await deps.showPairing?.({
    code: created.code,
    url:
      created.pairUrl ??
      `${apiUrl}/auth/pair?code=${encodeURIComponent(created.code)}`,
  });
  const token = await pollForSessionToken(
    apiUrl,
    created.secret,
    deps.pollIntervalMs ?? DEFAULT_POLL_MS,
  );

  await storeSessionAndClearLegacyTokens(deps, token);
}

export async function signOut(deps: AuthDeps): Promise<void> {
  const token = await deps.secrets.get(SESSION_KEY);
  const apiUrl = apiUrlOf(deps);

  await deps.secrets.delete(SESSION_KEY);

  if (!token || !apiUrl) {
    return;
  }

  try {
    await postJson(
      `${apiUrl}/api/auth/logout`,
      {},
      { Authorization: `Bearer ${token}` },
    );
  } catch {
    // The local session is already gone; the server's one expires on its own.
  }
}

async function requirePairingApiUrl(deps: AuthDeps): Promise<string> {
  const apiUrl = apiUrlOf(deps);

  enforceTrue(apiUrl, Error, "lore.apiUrl is not configured");
  enforceTrue(
    await pairingOn(apiUrl),
    Error,
    "pairing sign-in is not on for this install",
  );

  return apiUrl;
}

interface CreatedPairing {
  code: string;
  secret: string;
  pairUrl: string | null;
}

async function requestPairing(apiUrl: string): Promise<CreatedPairing> {
  const created = await postJson(`${apiUrl}/api/auth/pairings`, {
    client_kind: "vscode-extension",
  });

  enforceTrue(created.ok, Error, `pairing request failed (${created.status})`);
  const body = (await created.json()) as Record<string, unknown>;

  enforceTrue(
    isNonEmptyString(body.code) && isNonEmptyString(body.secret),
    Error,
    "pairing answered without a code or secret",
  );

  return {
    code: body.code,
    secret: body.secret,
    pairUrl: httpUrlOrNull(body.pair_url),
  };
}

/** The pairing page's link as lore-api answers it: the web UI's host can differ from the API's. */
function httpUrlOrNull(value: unknown): string | null {
  if (!isNonEmptyString(value)) {
    return null;
  }

  try {
    const { protocol } = new URL(value);

    return protocol === "http:" || protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

// A pairing lives ten minutes (FR-421); the client's own clock, not the server's timestamp, bounds the wait.
const PAIRING_WINDOW_MS = 10 * 60 * 1000;

async function pollForSessionToken(
  apiUrl: string,
  secret: string,
  pollIntervalMs: number,
): Promise<string> {
  const deadline = Date.now() + PAIRING_WINDOW_MS;

  for (;;) {
    const res = await postJson(`${apiUrl}/api/auth/pairings/claim`, { secret });

    if (!res.ok) {
      enforceTrue(
        Date.now() <= deadline,
        Error,
        "pairing expired before it was confirmed",
      );
      await sleep(pollIntervalMs);
      continue;
    }

    return await readClaimToken(res);
  }
}

async function readClaimToken(res: Response): Promise<string> {
  const body = (await res.json()) as { token?: unknown };

  enforceTrue(
    isNonEmptyString(body.token),
    Error,
    "pairing claim answered without a session token",
  );

  return body.token;
}

const GLOBAL_CONFIGURATION_TARGET = true;

async function storeSessionAndClearLegacyTokens(
  deps: AuthDeps,
  token: string,
): Promise<void> {
  await deps.secrets.store(SESSION_KEY, token);
  await deps.config.update("token", undefined, GLOBAL_CONFIGURATION_TARGET);
  unsetGitConfigGlobal("lore.ingest-token");
}

function apiUrlOf({ config }: AuthDeps): string | null {
  return resolveCredentialField(
    config.get<string>("apiUrl"),
    gitConfigGlobal("lore.api-url"),
  );
}

const REQUEST_TIMEOUT_MS = 15_000;

/** Pairing is on only when lore-api says so; an unreachable or silent install keeps the legacy token (FR-362). */
async function pairingOn(apiUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${apiUrl}/api/auth/pairings/available`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) {
      return false;
    }
    const body = (await res.json()) as { available?: unknown };

    return body.available === true;
  } catch {
    return false;
  }
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
