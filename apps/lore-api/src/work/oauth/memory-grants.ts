// The in-memory grants, for the token endpoint's tests: the same rules as lore.oauth_grants (one hour, rotation, a spent refresh token ends the grant), against the clock it is given. It also answers which access tokens are live, as lore-api's bearer check would.

import { hashOf, newSecret } from "./authorizations.js";
import {
  accessExpiry,
  issued,
  newAccessToken,
  type GrantOutcome,
  type OAuthGrants,
  type RefreshGrant,
  type StartGrant,
  type ExchangeGrant,
  type ExchangedToken,
  EXCHANGE_TTL_MS,
} from "./grants.js";

interface MemoryGrant {
  clientId: string;
  audience: string;
  login: string;
  endsAt: number;
  accessHash: string;
  accessExpiresAt: number;
  refreshHash: string;
  spent: Set<string>;
  ended: boolean;
  exchanged: Map<string, { subjectHash: string; expiresAt: number }>;
}

export interface MemoryGrants extends OAuthGrants {
  /** The login and audience a live access token belongs to, or undefined. */
  holder(accessToken: string): { login: string; audience: string } | undefined;
  /** The login a live exchanged token serves, or undefined. */
  exchangedHolder(token: string): string | undefined;
}

export function memoryOAuthGrants(options: Clock): MemoryGrants {
  const grants: MemoryGrant[] = [];
  const { now } = options;

  return {
    start: async (input) => start(grants, options, input),
    refresh: async (input) => refresh(grants, now(), input),
    holder: (accessToken) => holderOf(grants, now(), accessToken),
    exchange: async (input) => exchange(grants, now(), input),
    exchangedHolder: (token) => exchangedHolderOf(grants, now(), token),
  };
}

interface Clock {
  now: () => number;
  sessionMs: number;
}

function start(
  grants: MemoryGrant[],
  clock: Clock,
  input: StartGrant,
): GrantOutcome {
  const { grant } = input.signedIn;
  const login = grant?.login;
  const now = clock.now();

  return login
    ? open(grants, now, {
        clientId: input.clientId,
        audience: input.audience,
        login,
        endsAt: now + clock.sessionMs,
      })
    : "invalid_grant";
}

function holderOf(grants: MemoryGrant[], now: number, accessToken: string) {
  const grant = grants.find(
    (g) =>
      !g.ended &&
      g.accessHash === hashOf(accessToken) &&
      g.accessExpiresAt > now,
  );

  return grant && { login: grant.login, audience: grant.audience };
}

function open(
  grants: MemoryGrant[],
  now: number,
  owner: Pick<MemoryGrant, "clientId" | "audience" | "login" | "endsAt">,
): GrantOutcome {
  const grant = {
    ...owner,
    accessHash: "",
    accessExpiresAt: 0,
    refreshHash: "",
    spent: new Set<string>(),
    exchanged: new Map(),
    ended: false,
  };

  grants.push(grant);

  return rotate(grant, now);
}

function refresh(
  grants: MemoryGrant[],
  now: number,
  input: RefreshGrant,
): GrantOutcome {
  const hash = hashOf(input.refreshToken);
  const spentIn = grants.find((g) => g.spent.has(hash));

  if (spentIn) {
    spentIn.ended = true;
  }
  const grant = grants.find((g) => !g.ended && g.refreshHash === hash);

  if (!grant || grant.clientId !== input.clientId || grant.endsAt <= now) {
    return "invalid_grant";
  }

  return grant.audience === input.audience
    ? rotate(grant, now)
    : "invalid_target";
}

function rotate(grant: MemoryGrant, now: number): GrantOutcome {
  const accessToken = newAccessToken();
  const refreshToken = newSecret();

  grant.spent.add(grant.refreshHash);
  grant.accessHash = hashOf(accessToken);
  grant.accessExpiresAt = accessExpiry(now, grant.endsAt);
  grant.refreshHash = hashOf(refreshToken);

  return issued(accessToken, refreshToken, grant.accessExpiresAt - now);
}

function exchange(
  grants: MemoryGrant[],
  now: number,
  { subjectToken, audience }: ExchangeGrant,
): ExchangedToken | "invalid_grant" {
  const subjectHash = hashOf(subjectToken);
  const grant = grants.find(
    (g) => !g.ended && g.accessHash === subjectHash && g.accessExpiresAt > now,
  );

  if (grant?.audience !== audience) {
    return "invalid_grant";
  }
  const accessToken = newAccessToken();
  const expiresAt = Math.min(now + EXCHANGE_TTL_MS, grant.accessExpiresAt);

  grant.exchanged.set(hashOf(accessToken), { subjectHash, expiresAt });

  return { accessToken, expiresIn: Math.floor((expiresAt - now) / 1000) };
}

/** As lore-api's bearer check: live while unexpired and while the grant still holds the subject it was exchanged for. */
function exchangedHolderOf(grants: MemoryGrant[], now: number, token: string) {
  const grant = grants.find((g) => {
    const entry = g.exchanged.get(hashOf(token));

    return (
      !g.ended && entry?.subjectHash === g.accessHash && entry.expiresAt > now
    );
  });

  return grant?.login;
}
