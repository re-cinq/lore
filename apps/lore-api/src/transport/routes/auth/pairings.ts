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
  findOpenPairing,
} from "../../../work/auth/pairings.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { OkSchema } from "../../http/ok-schema.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { withPool } from "../with-pool.js";
import { runInTransaction } from "@re-cinq/lore-shared";
import type { OAuthConfig } from "./oauth-config.js";
import {
  AvailableSchema,
  ClaimBody,
  ConfirmBody,
  LookupParams,
  PairingInfoSchema,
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
          pair_url: pairUrl(pairing.code),
        })
        .code(201);
    }),
  };
}

/** The web UI's pairing page for a code, or null where no UI is configured (FR-417). */
function pairUrl(code: string): string | null {
  const ui = process.env.LORE_UI_URL?.trim().replace(/\/+$/, "");

  return ui ? `${ui}/auth/pair?code=${encodeURIComponent(code)}` : null;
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

const lookupOptions = zodResponse(
  { ...bearerScope("read"), validate: { params: zodValidate(LookupParams) } },
  PairingInfoSchema,
  {
    name: "AuthPairingLookup",
    description:
      "A signed-in person reads the kind of client and the time it asked, before confirming its code",
    errors: [404],
  },
);

/** What the pairing page shows before the person confirms (FR-427). */
export function lookupPairingRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/auth/pairings/{code}",
    options: lookupOptions,
    handler: withPool(getPool, async (pool, request, h) => {
      const { code } = request.params as z.infer<typeof LookupParams>;
      const pairing = await findOpenPairing(pool, code);

      enforceTrue(pairing, apiError(404), "unknown or expired code");

      return h.response({
        code: pairing.code,
        client_kind: pairing.clientKind,
        created_at: pairing.createdAt,
        expires_at: pairing.expiresAt,
      });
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

const availableOptions = zodResponse(
  { auth: false as const },
  AvailableSchema,
  {
    name: "AuthPairingAvailable",
    description:
      "Whether pairing sign-in is on, for a client that holds no credential",
  },
);

/** A client with no credential asks before it offers a code: pairing needs the same GitHub sign-in the web UI runs, so it is on exactly while that is configured (FR-352). */
export function availablePairingsRoute(
  config: () => OAuthConfig | null,
): ServerRoute {
  return {
    method: "GET",
    path: "/api/auth/pairings/available",
    options: availableOptions,
    handler: () => ({ available: config() !== null }),
  };
}
