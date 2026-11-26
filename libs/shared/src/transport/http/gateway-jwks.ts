// Reads the floor's public key set for gateway tokens (specs/visit-gateway-token FR-020 to FR-022, FR-026).

import type { JsonWebKey } from "node:crypto";
import { enforceTrue } from "../../lib/enforce.js";

export interface GatewayJwk extends JsonWebKey {
  kid?: string;
}

const FRESH_MS = 5 * 60_000;
const UNKNOWN_KID_REFRESH_MS = 60_000;
const OUTAGE_LIMIT_MS = 60 * 60_000;
const DEADLINE_MS = 10_000;

interface HeldKeySet {
  keys: GatewayJwk[];
  fetchedAt: number;
}

interface FloorCacheState {
  held?: HeldKeySet;
  inFlight?: Promise<HeldKeySet>;
}

/** One cache per fetch function: the process's own fetch shares one, a stand-in gets its own. */
const floorStates = new WeakMap<typeof fetch, Map<string, FloorCacheState>>();

/** The floor's key with this id, or undefined; throws keys_unavailable past the outage limit. */
export async function findGatewayKey(
  floorApiUrl: string,
  kid: unknown,
  doFetch: typeof fetch = fetch,
  deadlineMs = DEADLINE_MS,
): Promise<GatewayJwk | undefined> {
  if (!isNonEmptyString(kid)) {
    return undefined;
  }

  const now = Date.now();
  const held = floorState(doFetch, floorApiUrl).held;

  if (answersWithoutRefresh(held, kid, now)) {
    return matchingKey(held.keys, kid);
  }

  const keys = await refreshedOrHeldKeys(floorApiUrl, doFetch, deadlineMs, now);

  return matchingKey(keys, kid);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function answersWithoutRefresh(
  held: HeldKeySet | undefined,
  kid: string,
  now: number,
): held is HeldKeySet {
  if (!held || now - held.fetchedAt >= FRESH_MS) {
    return false;
  }

  return (
    now - held.fetchedAt < UNKNOWN_KID_REFRESH_MS ||
    matchingKey(held.keys, kid) !== undefined
  );
}

function matchingKey(keys: GatewayJwk[], kid: string): GatewayJwk | undefined {
  return keys.find((jwk) => jwk.kid === kid);
}

async function refreshedOrHeldKeys(
  floorApiUrl: string,
  doFetch: typeof fetch,
  deadlineMs: number,
  now: number,
): Promise<GatewayJwk[]> {
  const state = floorState(doFetch, floorApiUrl);

  try {
    return (await refreshKeys(state, floorApiUrl, doFetch, deadlineMs)).keys;
  } catch (err) {
    if (state.held && now - state.held.fetchedAt < OUTAGE_LIMIT_MS) {
      return state.held.keys;
    }

    throw new Error(`keys_unavailable: ${errorMessage(err)}`, { cause: err });
  }
}

function floorState(
  doFetch: typeof fetch,
  floorApiUrl: string,
): FloorCacheState {
  let byFloor = floorStates.get(doFetch);

  if (!byFloor) {
    byFloor = new Map();
    floorStates.set(doFetch, byFloor);
  }

  let state = byFloor.get(floorApiUrl);

  if (!state) {
    state = {};
    byFloor.set(floorApiUrl, state);
  }

  return state;
}

function refreshKeys(
  state: FloorCacheState,
  floorApiUrl: string,
  doFetch: typeof fetch,
  deadlineMs: number,
): Promise<HeldKeySet> {
  if (state.inFlight) {
    return state.inFlight;
  }

  const request = loadHeldKeySet(state, floorApiUrl, doFetch, deadlineMs);

  state.inFlight = request;

  return request;
}

async function loadHeldKeySet(
  state: FloorCacheState,
  floorApiUrl: string,
  doFetch: typeof fetch,
  deadlineMs: number,
): Promise<HeldKeySet> {
  try {
    const keys = await fetchBeforeDeadline(floorApiUrl, doFetch, deadlineMs);
    const next: HeldKeySet = { keys, fetchedAt: Date.now() };

    state.held = next;

    return next;
  } finally {
    state.inFlight = undefined;
  }
}

async function fetchBeforeDeadline(
  floorApiUrl: string,
  doFetch: typeof fetch,
  deadlineMs: number,
): Promise<GatewayJwk[]> {
  const controller = new AbortController();
  const deadline = deadlineRace(controller, deadlineMs);

  try {
    return await Promise.race([
      fetchKeys(floorApiUrl, doFetch, controller.signal),
      deadline.expired,
    ]);
  } finally {
    deadline.cancel();
  }
}

function deadlineRace(
  controller: AbortController,
  deadlineMs: number,
): { expired: Promise<never>; cancel: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const timeoutError = new Error("gateway jwks fetch timed out");

      controller.abort(timeoutError);
      reject(timeoutError);
    }, deadlineMs);
  });

  return { expired, cancel: () => clearTimeout(timer) };
}

async function fetchKeys(
  floorApiUrl: string,
  doFetch: typeof fetch,
  signal: AbortSignal,
): Promise<GatewayJwk[]> {
  const url = `${floorApiUrl.replace(/\/+$/, "")}/.well-known/jwks.json`;
  const response = await doFetch(url, { redirect: "error", signal });

  enforceTrue(response.ok, Error, `GET ${url} failed: ${response.status}`);
  const body: unknown = await response.json();

  enforceTrue(hasKeyList(body), Error, `GET ${url} returned no keys array`);

  return body.keys;
}

function hasKeyList(body: unknown): body is { keys: GatewayJwk[] } {
  if (typeof body !== "object" || body === null || !("keys" in body)) {
    return false;
  }

  const { keys } = body as { keys: unknown };

  return Array.isArray(keys) && keys.every(isKeyObject);
}

function isKeyObject(entry: unknown): entry is GatewayJwk {
  return typeof entry === "object" && entry !== null && !Array.isArray(entry);
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
