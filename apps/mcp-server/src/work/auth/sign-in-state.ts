// The one pairing a server waits on: dedup while it lives, background polling, stop on refusal or expiry.
import {
  pairPageUrl,
  type ClaimResult,
  type Pairing,
} from "@re-cinq/lore-shared/lib/pairing-client.js";
import type { SessionStore } from "./session-store.js";

export interface SignInView {
  url: string;
  code: string;
  expiresAt: string;
}

export interface SignInState {
  start(apiUrl: string): Promise<SignInView>;
  cancel(): void;
}

export interface SignInStateDeps {
  client: {
    createPairing(apiUrl: string, clientKind: string): Promise<Pairing>;
    claimPairing(apiUrl: string, secret: string): Promise<ClaimResult>;
  };
  store: SessionStore;
  unsetGitToken: () => Promise<void>;
  pollMs: number;
}

interface ActivePairing {
  apiUrl: string;
  secret: string;
  view: SignInView;
  expires: number;
  timer?: ReturnType<typeof setTimeout>;
}

interface ActiveHolder {
  active: ActivePairing | null;
}

export function createSignInState(deps: SignInStateDeps): SignInState {
  const holder: ActiveHolder = { active: null };

  return {
    start: (apiUrl) => startSignIn(deps, holder, apiUrl),
    cancel: () => stopActive(holder),
  };
}

async function startSignIn(
  deps: SignInStateDeps,
  holder: ActiveHolder,
  apiUrl: string,
): Promise<SignInView> {
  if (isReusableActive(holder.active, apiUrl)) {
    return holder.active.view;
  }

  stopActive(holder);
  const pairing = await deps.client.createPairing(apiUrl, "mcp-server");
  const next = toActivePairing(apiUrl, pairing);

  holder.active = next;
  schedulePoll(deps, holder, next);

  return next.view;
}

function isReusableActive(
  active: ActivePairing | null,
  apiUrl: string,
): active is ActivePairing {
  return Boolean(
    active && active.apiUrl === apiUrl && Date.now() < active.expires,
  );
}

function toActivePairing(apiUrl: string, pairing: Pairing): ActivePairing {
  return {
    apiUrl,
    secret: pairing.secret,
    expires: pairing.expires_at.getTime(),
    view: {
      url: pairPageUrl(apiUrl, pairing),
      code: pairing.code,
      expiresAt: pairing.expires_at.toISOString(),
    },
  };
}

function schedulePoll(
  deps: SignInStateDeps,
  holder: ActiveHolder,
  pairing: ActivePairing,
): void {
  const arm = (): void => {
    pairing.timer = setTimeout(() => {
      void runPollTick(deps, holder, pairing, arm);
    }, deps.pollMs);
  };

  arm();
}

async function runPollTick(
  deps: SignInStateDeps,
  holder: ActiveHolder,
  pairing: ActivePairing,
  rearm: () => void,
): Promise<void> {
  if (await pollOnce(deps, holder, pairing)) {
    rearm();
  }
}

async function pollOnce(
  deps: SignInStateDeps,
  holder: ActiveHolder,
  pairing: ActivePairing,
): Promise<boolean> {
  if (!isCurrentAndLive(holder, pairing)) {
    return false;
  }

  const result = await deps.client.claimPairing(pairing.apiUrl, pairing.secret);

  if (holder.active !== pairing) {
    return false;
  }

  return settleClaim(deps, holder, pairing.apiUrl, result);
}

function isCurrentAndLive(
  holder: ActiveHolder,
  pairing: ActivePairing,
): boolean {
  if (holder.active !== pairing) {
    return false;
  }

  if (Date.now() >= pairing.expires) {
    stopActive(holder);

    return false;
  }

  return true;
}

async function settleClaim(
  deps: SignInStateDeps,
  holder: ActiveHolder,
  apiUrl: string,
  result: ClaimResult,
): Promise<boolean> {
  if (result.status === "pending") {
    return true;
  }

  stopActive(holder);

  if (result.status === "claimed") {
    await persistClaimedSession(deps, apiUrl, result.token);
  }

  return false;
}

async function persistClaimedSession(
  deps: SignInStateDeps,
  apiUrl: string,
  token: string,
): Promise<void> {
  try {
    await deps.store.set(apiUrl, token);
    await deps.unsetGitToken();
  } catch {
    // The person signs in again; nothing here may carry the session out.
  }
}

function stopActive(holder: ActiveHolder): void {
  if (holder.active?.timer) {
    clearTimeout(holder.active.timer);
  }

  holder.active = null;
}
