import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import {
  utopiaAutoSetupConfigured,
  utopiaClientFrom,
} from "@re-cinq/lore-shared/utopia/utopia-client.js";
import type { Pool, PoolClient } from "pg";
import type { Request, ResponseToolkit, ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import { zodResponse } from "../../../http/zod-response.js";
import { bearerScope, principalOf } from "../../../http/bearer-scope.js";
import { zodValidate } from "../../../http/zod-validate.js";
import { withPool } from "../../with-pool.js";
import { listUtopiaBases } from "../../../../outbound/utopia/sources.js";
import {
  restrictBases,
  type RestrictBy,
} from "../../../../work/utopia/setup/restrict-bases.js";
import { loreSession } from "../../../../work/utopia/setup/auto-setup.js";
import { verifiedVisibility } from "../../../../work/utopia/setup/base-visibility.js";
import { enforceUtopiaConfigured, SessionToken } from "./setup.js";

const RestrictBasesBody = z.object({
  /** The Utopia session JWT of a person who is admin of the bases; used for this call alone, never stored and never logged. */
  session_token: SessionToken,
  /** The email of the Utopia account whose token lore-api holds (`UTOPIA_TOKEN`): a base whose member list lacks it is left open. */
  lore_email: z.string().trim().min(3).max(320),
});

type RestrictBasesBody = z.infer<typeof RestrictBasesBody>;

const BaseRef = { name: z.string(), kb_id: z.string() };

const RestrictBasesResultSchema = z.object({
  bases: z.array(
    z.object({
      ...BaseRef,
      outcome: z.enum([
        "restricted",
        "stays_open",
        "refused",
        "lore_not_member",
        "timeout",
        "no_answer",
        "lore_lost_access",
      ]),
      message: z.string().optional(),
      /** The base was restricted, Lore's own token could not read it afterwards, and it was opened again. */
      reverted: z.boolean().optional(),
      /** The base was already restricted before this call and was not patched. */
      unchanged: z.boolean().optional(),
      /** The PATCH got no clear answer and Lore's token still lists the base open: run the route again in a minute. */
      pending: z.boolean().optional(),
    }),
  ),
  visibility: z.array(
    z.object({
      ...BaseRef,
      state: z.enum(["restricted", "open", "default", "unreachable"]),
    }),
  ),
  /** Set when Lore's token could not list the bases after the change: `visibility` is then empty, and `bases` still says what was done. */
  visibility_error: z.string().optional(),
});

const RESTRICT_OPTIONS = {
  ...bearerScope("admin"),
  validate: { payload: zodValidate(RestrictBasesBody) },
};

/** POST /api/utopia/bases/restrict — every knowledge base Lore set up made restricted in place under a person's Utopia session, once the Lore person is on its member list, and opened again when Lore's own token stops reading it; then each base as Lore's own token now sees it. Only a service token may call it, never a person's session (specs/utopia-graph-mirror FR5.10). */
export function utopiaRestrictBasesRoute(
  getPool: () => Pool | null,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/utopia/bases/restrict",
    options: zodResponse(RESTRICT_OPTIONS, RestrictBasesResultSchema, {
      name: "UtopiaRestrictBasesResult",
      description:
        "What Utopia answered for each of Lore's knowledge bases, and who can read each one now, as Lore's token sees it",
      errors: [400, 409],
    }),
    handler: withPool(getPool, serveRestrictBases),
  };
}

async function serveRestrictBases(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
) {
  await enforceServiceToken(pool, request);
  enforceLoreToken();
  const body = request.payload as RestrictBasesBody;
  const answer = await oneRunAtATime(pool, async () => ({
    bases: await restrictBases(restrictBy(body), await listUtopiaBases(pool)),
    ...(await verifiedVisibility(pool, process.env)),
  }));

  return h.response(answer);
}

const RUN_LOCK_KEY = "lore:utopia-bases-restrict";

/** Handed to `release`, which then closes the connection instead of pooling it. */
const NOT_POOLED_AGAIN = new Error("the run lock's connection is closed");

/** One run at a time across every lore-api replica: a session advisory lock on one connection, held for the run. A second call meanwhile is a 409 `restrict_running` and changes nothing. The connection is dropped, not pooled, afterwards, so the lock never outlives the run, even when the unlock itself fails. */
async function oneRunAtATime<T>(pool: Pool, run: () => Promise<T>): Promise<T> {
  const client = await pool.connect();

  try {
    return await whileLocked(client, run);
  } finally {
    client.release(NOT_POOLED_AGAIN);
  }
}

async function whileLocked<T>(
  client: PoolClient,
  run: () => Promise<T>,
): Promise<T> {
  await enforceRunLock(client);

  try {
    return await run();
  } finally {
    await client
      .query("SELECT pg_advisory_unlock(hashtext($1))", [RUN_LOCK_KEY])
      .catch(() => undefined);
  }
}

async function enforceRunLock(client: PoolClient): Promise<void> {
  const { rows } = await client.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
    [RUN_LOCK_KEY],
  );

  enforceTrue(
    rows.at(0)?.locked === true,
    apiError(409, { code: "restrict_running" }),
    "another call is restricting Lore's Utopia bases; run this one again when it has answered",
  );
}

function restrictBy(body: RestrictBasesBody): RestrictBy {
  return {
    session: utopiaClientFrom(process.env).withCredential(body.session_token),
    lore: loreSession(process.env),
    workspaceId: process.env.UTOPIA_WORKSPACE_ID!,
    loreEmail: body.lore_email,
  };
}

/** The route reads and changes the bases of every repository, which a person may not all be allowed to read (specs/github-decides-repo-access FR-259, FR-260). So a person's session is refused, and so is any stored token a person minted: its row keeps its maker (FR-044, FR-327). The deployment's own configured token has no row. */
async function enforceServiceToken(
  pool: Pool,
  request: Request,
): Promise<void> {
  const { user, tokenHash } = principalOf(request);

  enforceTrue(
    user === null && !(await madeByPerson(pool, tokenHash)),
    apiError(403),
    "restricting every Utopia base needs a service token no person minted, not a person's session or token",
  );
}

/** A stored token whose row names a person, or that is not a plain service token; a row that cannot be found counts as a person's. */
async function madeByPerson(
  pool: Pool,
  tokenHash: string | null,
): Promise<boolean> {
  if (tokenHash === null) {
    return false;
  }
  const { rows } = await pool.query<TokenMaker>(TOKEN_MAKER_SQL, [tokenHash]);
  const row = rows.at(0);

  return row?.kind !== "service" || row.github_id != null || row.login != null;
}

interface TokenMaker {
  kind: string;
  github_id: string | null;
  login: string | null;
}

const TOKEN_MAKER_SQL =
  "SELECT kind, github_id, login FROM pipeline.api_tokens WHERE token_hash = $1";

function enforceLoreToken(): void {
  enforceUtopiaConfigured();
  enforceTrue(
    utopiaAutoSetupConfigured(process.env),
    apiError(503),
    "restricting Lore's bases needs UTOPIA_TOKEN and UTOPIA_WORKSPACE_ID, so Lore can check what its own token still reads",
  );
}
