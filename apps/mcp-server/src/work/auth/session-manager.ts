// Pairing sign-in of the local MCP server: the session it holds, the pairing it waits on, and which credential a call sends.
import * as pairingClient from "@re-cinq/lore-shared/lib/pairing-client.js";
import type { SessionStore } from "./session-store.js";
import {
  createSignInState,
  type SignInState,
  type SignInView,
} from "./sign-in-state.js";

export type PairingClient = Pick<
  typeof pairingClient,
  | "pairingAvailable"
  | "createPairing"
  | "claimPairing"
  | "whoAmI"
  | "endSession"
>;

export type CredentialState =
  | { mode: "legacy" }
  | { mode: "session"; token: string }
  | { mode: "sign-in-required" };

export interface SessionManagerOptions {
  /** `LORE_API_URL`, read at call time; empty or undefined means offline. */
  apiUrl: () => string | undefined;
  store: SessionStore;
  /** Removes `lore.ingest-token` from the global git config. */
  unsetGitToken: () => Promise<void>;
  client?: PairingClient;
  pollMs?: number;
}

export interface SessionManager {
  state(): Promise<CredentialState>;
  signIn(): Promise<string>;
  signOut(): Promise<string>;
  status(): Promise<string>;
}

const POLL_MS = 2000;

interface ManagerContext {
  apiUrl: () => string | undefined;
  store: SessionStore;
  client: PairingClient;
  signInState: SignInState;
  available: boolean | null;
  verified: string | null;
}

export function createSessionManager(
  opts: SessionManagerOptions,
): SessionManager {
  const ctx = buildContext(opts);

  return {
    state: () => resolveCredentialState(ctx),
    signIn: () => runSignIn(ctx),
    status: () => readStatus(ctx),
    signOut: () => runSignOut(ctx),
  };
}

function buildContext(opts: SessionManagerOptions): ManagerContext {
  const client = opts.client ?? pairingClient;

  return {
    apiUrl: opts.apiUrl,
    store: opts.store,
    client,
    signInState: createSignInState({
      client,
      store: opts.store,
      unsetGitToken: opts.unsetGitToken,
      pollMs: opts.pollMs ?? POLL_MS,
    }),
    available: null,
    verified: null,
  };
}

async function runSignIn(ctx: ManagerContext): Promise<string> {
  const apiUrl = ctx.apiUrl();

  if (!apiUrl || !(await probeAvailable(ctx, apiUrl))) {
    return "This Lore install does not offer pairing sign-in. The server keeps using LORE_INGEST_TOKEN.";
  }

  const current = await resolveCredentialState(ctx);

  if (current.mode === "session") {
    return readStatus(ctx);
  }

  return describeSignIn(await ctx.signInState.start(apiUrl));
}

async function readStatus(ctx: ManagerContext): Promise<string> {
  const apiUrl = ctx.apiUrl();
  const current = await resolveCredentialState(ctx);

  if (!apiUrl || current.mode !== "session") {
    return "Not signed in to Lore.";
  }

  const who = await ctx.client.whoAmI(apiUrl, current.token);

  if (who.status === "unauthorized") {
    await ctx.store.clear(apiUrl);

    return "Not signed in to Lore.";
  }

  return `Signed in to Lore as ${who.login}.`;
}

async function runSignOut(ctx: ManagerContext): Promise<string> {
  const apiUrl = ctx.apiUrl();

  if (!apiUrl) {
    return "Signed out of Lore.";
  }

  ctx.signInState.cancel();
  const token = await ctx.store.get(apiUrl);

  if (token) {
    await ctx.client.endSession(apiUrl, token);
  }

  await ctx.store.clear(apiUrl);

  return "Signed out of Lore.";
}

async function resolveCredentialState(
  ctx: ManagerContext,
): Promise<CredentialState> {
  const apiUrl = ctx.apiUrl();

  if (!apiUrl || !(await probeAvailable(ctx, apiUrl))) {
    return { mode: "legacy" };
  }

  const token = await ctx.store.get(apiUrl);

  if (!token) {
    return { mode: "sign-in-required" };
  }

  return verifySessionToken(ctx, apiUrl, token);
}

async function verifySessionToken(
  ctx: ManagerContext,
  apiUrl: string,
  token: string,
): Promise<CredentialState> {
  if (ctx.verified === token) {
    return { mode: "session", token };
  }

  try {
    const who = await ctx.client.whoAmI(apiUrl, token);

    if (who.status === "ok") {
      ctx.verified = token;

      return { mode: "session", token };
    }

    await ctx.store.clear(apiUrl);
  } catch {
    // lore-api could not vouch for the session: ask the person to sign in.
  }

  return { mode: "sign-in-required" };
}

async function probeAvailable(
  ctx: ManagerContext,
  apiUrl: string,
): Promise<boolean> {
  if (ctx.available !== null) {
    return ctx.available;
  }

  const answer = await ctx.client.pairingAvailable(apiUrl);

  if (answer === null) {
    return false;
  }

  ctx.available = answer;

  return answer;
}

function describeSignIn(view: SignInView): string {
  return `Sign in to Lore: open ${view.url} and confirm the code ${view.code}.
The code expires at ${view.expiresAt}. This server signs in by itself once you confirm. Then call the tool you wanted again.`;
}
