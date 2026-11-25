// POST /api/auth/pairings, POST /api/auth/pairings/confirm — a client that holds no credential asks for a pairing: a short code for the person and a secret the client keeps. lore-api stores a hash of the secret, not the secret (FR-416, FR-426).

import type { ServerRoute } from "@hapi/hapi";
import type { Pool } from "pg";
import type { z } from "zod";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import {
  claimPairing,
  confirmPairing,
  createPairing,
} from "../../../work/auth/pairings.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { OkSchema } from "../../http/ok-schema.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { withPool } from "../with-pool.js";
import { runInTransaction } from "@re-cinq/lore-shared";
import {
  ClaimBody,
  ConfirmBody,
  PairingBody,
  PairingSchema,
  RedeemSchema,
} from "./auth-schemas.js";

const createOptions = zodResponse(
  { auth: false as const, validate: { payload: zodValidate(PairingBody) } },
  PairingSchema,
  {
    name: "AuthPairingCreate",
    description: "A pairing code for the person and a secret for the client",
    errors: [400],
  },
);

export function createPairingRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "POST",
    path: "/api/auth/pairings",
    options: createOptions,
    handler: withPool(getPool, async (pool, request, h) => {
      const { client_kind } = request.payload as z.infer<typeof PairingBody>;
      const pairing = await createPairing(pool, client_kind);

      return h
        .response({
          code: pairing.code,
          secret: pairing.secret,
          expires_at: pairing.expiresAt,
        })
        .code(201);
    }),
  };
}

const confirmOptions = zodResponse(
  { ...bearerScope("read"), validate: { payload: zodValidate(ConfirmBody) } },
  OkSchema,
  {
    name: "AuthPairingConfirm",
    description: "A signed-in person confirms the code a client shows",
    errors: [403, 404],
  },
);

/** The membership check of FR-236 runs in the bearer strategy, so a session that reaches the handler passed it (FR-419). */
export function confirmPairingRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "POST",
    path: "/api/auth/pairings/confirm",
    options: confirmOptions,
    handler: withPool(getPool, async (pool, request, h) => {
      const { code } = request.payload as z.infer<typeof ConfirmBody>;
      const { user } = principalOf(request);

      enforceTrue(user?.sessionId, apiError(403), "not a user session");
      const confirmed = await confirmPairing(pool, code, {
        sessionId: user.sessionId,
        githubId: user.githubId,
      });

      enforceTrue(confirmed, apiError(404), "unknown or expired code");

      return h.response({ ok: true });
    }),
  };
}

const claimOptions = zodResponse(
  { auth: false as const, validate: { payload: zodValidate(ClaimBody) } },
  RedeemSchema,
  {
    name: "AuthPairingClaim",
    description:
      "The client swaps its secret for the confirming person's session",
    errors: [401, 404],
  },
);

/** The session is created under the person's lock, once per pairing (FR-422, FR-467). */
export function claimPairingRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "POST",
    path: "/api/auth/pairings/claim",
    options: claimOptions,
    handler: withPool(getPool, async (pool, request, h) => {
      const { secret } = request.payload as z.infer<typeof ClaimBody>;
      const session = await runInTransaction(pool, (tx) =>
        claimPairing(tx, secret),
      );

      return h.response(presentClaimedSession(session));
    }),
  };
}

function presentClaimedSession(
  session: Awaited<ReturnType<typeof claimPairing>>,
) {
  return {
    token: session.token,
    expires_at: session.expiresAt,
    user: {
      login: session.user.login,
      name: session.user.name,
      avatar_url: session.user.avatarUrl,
    },
  };
}
