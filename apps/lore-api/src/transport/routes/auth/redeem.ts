// POST /api/auth/redeem — the web UI swaps the one-time code from the sign-in redirect for the person's session token. A code works once; the token lasts as long as the org setting session_length_hours says (8 hours when nothing is saved) and carries the person and the repos they can open.

import type { Request, ResponseToolkit, ServerRoute } from "@hapi/hapi";
import type { Pool } from "pg";
import type { z } from "zod";
import { runInTransaction, type PgPool } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { UserGrant } from "@re-cinq/lore-shared/models/login-handoff.js";
import {
  SESSION_LENGTH_KEY,
  sessionLengthMs,
} from "@re-cinq/lore-shared/session-length.js";
import type { HandoffContent } from "../../../work/auth/login-handoffs.js";
import { generationOf, lockPerson } from "../../../work/auth/person-access.js";
import { storeUserSessionTokens } from "../../../work/auth/user-session-tokens.js";
import {
  mintApiToken,
  type MintInput,
  type TokenUser,
} from "../../../work/tokens/mint-token.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { withPool } from "../with-pool.js";
import type { AuthDeps } from "./auth-deps.js";
import { RedeemBody, RedeemSchema } from "./auth-schemas.js";

const OPTIONS = zodResponse(
  { auth: false as const, validate: { payload: zodValidate(RedeemBody) } },
  RedeemSchema,
  {
    name: "LoginRedeem",
    description: "A web session token for the person who just signed in",
    errors: [401],
  },
);

export function redeemRoute(deps: AuthDeps): ServerRoute {
  return {
    method: "POST",
    path: "/api/auth/redeem",
    options: OPTIONS,
    handler: withPool(deps.getPool, (pool, request, h) =>
      startSession(deps, pool, request, h),
    ),
  };
}

async function startSession(
  deps: AuthDeps,
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
) {
  const { code } = request.payload as z.infer<typeof RedeemBody>;
  const { token, expiresAt, grant } = await runInTransaction(pool, (tx) =>
    redeemHandoff(deps, tx, code),
  );

  return h.response({
    token,
    expires_at: expiresAt,
    user: { login: grant.login, name: grant.name, avatar_url: grant.avatarUrl },
  });
}

async function redeemHandoff(
  deps: AuthDeps,
  tx: PgPool,
  code: string,
): Promise<{ token: string; expiresAt: Date; grant: UserGrant }> {
  const handoff = await deps.handoffs.take(code, "redeem", tx);

  enforceTrue(handoff?.grant, apiError(401), "invalid or used code");
  enforceTrue(handoff.grant.githubId, apiError(401), "invalid or used code");
  await lockAtGeneration(tx, handoff.grant.githubId, handoff.generation);
  const expiresAt = new Date(Date.now() + (await sessionLength(tx)));
  const minted = await mintApiToken(
    tx,
    sessionToken(handoff.grant, handoff.generation, expiresAt),
  );

  await storeSealedTokens(tx, minted.row.id, handoff);

  return { token: minted.token, expiresAt, grant: handoff.grant };
}

export async function storeSealedTokens(
  tx: PgPool,
  sessionId: string,
  handoff: HandoffContent,
): Promise<void> {
  if (!handoff.encryptedTokens) {
    return;
  }
  await storeUserSessionTokens(tx, sessionId, {
    encryptedTokens: handoff.encryptedTokens,
    accessTokenExpiresAt: handoff.accessTokenExpiresAt ?? null,
    refreshTokenExpiresAt: handoff.refreshTokenExpiresAt ?? null,
  });
}

/** Under the person's lock, a sign-in that began before the person was removed or revoked creates no session (FR-395). */
async function lockAtGeneration(
  tx: PgPool,
  githubId: number,
  generationOnCode: number | null | undefined,
): Promise<void> {
  await lockPerson(tx, githubId);
  enforceTrue(
    generationOnCode === (await generationOf(tx, githubId)),
    apiError(401),
    "sign-in is out of date, start again",
  );
}

/** How long a sign-in started now lasts, from the org settings. */
export async function sessionLength(pool: PgPool): Promise<number> {
  const { rows } = await pool.query<{ value: string }>(
    `SELECT value FROM lore.settings WHERE key = $1`,
    [SESSION_LENGTH_KEY],
  );

  return sessionLengthMs(rows[0]?.value);
}

export function sessionToken(
  grant: UserGrant,
  generation: number | null | undefined,
  expiresAt: Date,
): MintInput {
  return {
    name: `web-ui session ${grant.login}`,
    scopes: grant.scopes,
    createdBy: grant.login,
    expiresAt,
    kind: "user",
    user: { ...userOf(grant), generation },
  };
}

function userOf(grant: UserGrant): TokenUser {
  return {
    login: grant.login,
    displayName: grant.name,
    avatarUrl: grant.avatarUrl,
    repos: grant.repos,
    repoIds: grant.repoIds,
    githubId: grant.githubId,
  };
}
