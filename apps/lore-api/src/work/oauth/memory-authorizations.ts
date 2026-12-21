// The in-memory store of a client's sign-ins, for tests: the same steps as lore.oauth_authorizations (open, approved, coded) and the same ten minutes and one-minute code, against the clock it is given.

import {
  CODE_TTL_MS,
  hashOf,
  newSecret,
  REQUEST_TTL_MS,
  type AuthorizationRequest,
  type OAuthAuthorizations,
} from "./authorizations.js";

type Stage = "open" | "approved" | "coded" | "gone";

interface MemoryRow {
  request: AuthorizationRequest;
  stage: Stage;
  expiresAt: number;
  codeHash?: string;
}

interface Store {
  rows: Map<string, MemoryRow>;
  now: () => number;
}

export function memoryOAuthAuthorizations(
  options: { now?: () => number } = {},
): OAuthAuthorizations {
  const store: Store = { rows: new Map(), now: options.now ?? Date.now };

  return {
    open: async (request) => openRow(store, request),
    approve: async (id) => move(store, hashOf(id), "open", "approved"),
    decline: async (id) => move(store, hashOf(id), "open", "gone"),
    bindCode: async (id, code) => bindCode(store, id, code),
    takeCode: async (code) => takeCode(store, code),
    drop: async (id) => move(store, hashOf(id), "approved", "gone"),
  };
}

function openRow(store: Store, request: AuthorizationRequest): string {
  const requestId = newSecret();
  const expiresAt = store.now() + REQUEST_TTL_MS;

  store.rows.set(hashOf(requestId), { request, stage: "open", expiresAt });

  return requestId;
}

function bindCode(
  store: Store,
  requestId: string,
  code: string,
): AuthorizationRequest | undefined {
  const request = move(store, hashOf(requestId), "approved", "coded");
  const row = store.rows.get(hashOf(requestId));

  if (request && row) {
    row.codeHash = hashOf(code);
    row.expiresAt = store.now() + CODE_TTL_MS;
  }

  return request;
}

function takeCode(
  store: Store,
  code: string,
): AuthorizationRequest | undefined {
  const entry = [...store.rows].find(
    ([, row]) => row.codeHash === hashOf(code),
  );

  return entry && move(store, entry[0], "coded", "gone");
}

/** Moves a live row, by the hash of its request id, from one step to the next and answers its request; undefined when it is not at that step or has run out. */
function move(
  store: Store,
  key: string,
  from: Stage,
  to: Stage,
): AuthorizationRequest | undefined {
  const row = store.rows.get(key);

  if (row?.stage !== from || row.expiresAt <= store.now()) {
    return undefined;
  }
  row.stage = to;

  if (to === "gone") {
    store.rows.delete(key);
  }

  return row.request;
}
