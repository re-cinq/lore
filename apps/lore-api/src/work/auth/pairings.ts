// A pairing: a client with no credential asks for a short code the person confirms and a secret the client keeps. Only the secret's sha256 is stored (FR-426); a pairing lasts ten minutes (FR-421).

import { createHash, randomBytes, randomInt } from "node:crypto";
import type { PgPool } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import {
  SESSION_LENGTH_KEY,
  sessionLengthMs,
} from "@re-cinq/lore-shared/session-length.js";
import { mintApiToken } from "../tokens/mint-token.js";
import { generationOf, lockPerson } from "./person-access.js";

export const PAIRING_TTL_MINUTES = 10;

/** No 0/O or 1/I/L, which a person reading a screen would confuse. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;

export interface NewPairing {
  code: string;
  secret: string;
  expiresAt: Date;
}

export const hashSecret = (secret: string): string =>
  createHash("sha256").update(secret).digest("hex");

const newUserCode = (): string =>
  Array.from(
    { length: CODE_LENGTH },
    () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
  ).join("");

/** Stores a pairing holding the hash of a fresh secret, and answers the code and the secret, which are not kept anywhere else. */
export async function createPairing(
  db: Pick<PgPool, "query">,
  clientKind: string,
): Promise<NewPairing> {
  const code = newUserCode();
  const secret = randomBytes(32).toString("base64url");
  const { rows } = await db.query<{ expiresAt: Date }>(
    `INSERT INTO lore.pairings (user_code, secret_hash, client_kind, expires_at)
     VALUES ($1, $2, $3, now() + interval '${PAIRING_TTL_MINUTES} minutes')
     RETURNING expires_at AS "expiresAt"`,
    [code, hashSecret(secret), clientKind],
  );

  return { code, secret, expiresAt: rows[0].expiresAt };
}

/** Records the confirming session on the unexpired, unconfirmed pairing with the code; false when no such pairing is open (FR-418, FR-421). */
export async function confirmPairing(
  db: Pick<PgPool, "query">,
  code: string,
  session: { sessionId: string; githubId: number },
): Promise<boolean> {
  const generation = await sessionGeneration(db, session.sessionId);
  const { rows } = await db.query(
    `UPDATE lore.pairings
     SET confirmed_at = now(), confirmed_session_id = $2, confirmed_github_id = $3, confirmed_generation = $4
     WHERE user_code = $1 AND confirmed_at IS NULL AND expires_at > now()
     RETURNING id`,
    [code.toUpperCase(), session.sessionId, session.githubId, generation],
  );

  return rows.length > 0;
}

export interface OpenPairing {
  code: string;
  clientKind: string;
  createdAt: Date;
  expiresAt: Date;
}

/** The open pairing with the code, for the person to read before confirming it (FR-427); undefined when none is open. */
export async function findOpenPairing(
  db: Pick<PgPool, "query">,
  code: string,
): Promise<OpenPairing | undefined> {
  const { rows } = await db.query<OpenPairing>(
    `SELECT user_code AS code, client_kind AS "clientKind",
       created_at AS "createdAt", expires_at AS "expiresAt"
     FROM lore.pairings
     WHERE user_code = $1 AND confirmed_at IS NULL AND expires_at > now()`,
    [code.toUpperCase()],
  );

  return rows[0];
}

async function sessionGeneration(
  db: Pick<PgPool, "query">,
  sessionId: string,
): Promise<number | null> {
  const { rows } = await db.query<{ generation: number | null }>(
    `SELECT generation FROM pipeline.api_tokens WHERE id = $1`,
    [sessionId],
  );

  return rows[0]?.generation ?? null;
}

export interface ClaimedSession {
  token: string;
  expiresAt: Date;
  user: { login: string; name: string; avatarUrl: string };
}

interface ConfirmedPairing {
  id: string;
  confirmedSessionId: string;
  confirmedGithubId: string | number;
  confirmedGeneration: number | null;
  clientKind: string;
}

interface ConfirmingSession {
  login: string;
  display_name: string;
  avatar_url: string;
  repos: string[];
  github_repo_ids: string[] | null;
  scopes: string[];
}

const CONFIRMED_PAIRING_SQL = `SELECT id,
  confirmed_session_id AS "confirmedSessionId",
  confirmed_github_id AS "confirmedGithubId",
  confirmed_generation AS "confirmedGeneration",
  client_kind AS "clientKind"
  FROM lore.pairings
  WHERE secret_hash = $1 AND confirmed_at IS NOT NULL AND claimed_at IS NULL`;

/** Under the person's lock, spends the confirmed pairing the secret belongs to and creates the one session it yields; refused when there is none to spend, or when the person's generation moved past the confirming session's (FR-422, FR-467). */
export async function claimPairing(
  tx: PgPool,
  secret: string,
): Promise<ClaimedSession> {
  const pairing = await readConfirmedPairing(tx, secret);
  const githubId = Number(pairing.confirmedGithubId);

  await lockPerson(tx, githubId);
  const generation = await generationOf(tx, githubId);

  enforceTrue(
    (pairing.confirmedGeneration ?? 0) === generation,
    apiError(401),
    "confirmation is out of date, start again",
  );
  await spendPairing(tx, pairing.id);

  return mintFor(tx, pairing, { githubId, generation });
}

async function readConfirmedPairing(
  tx: PgPool,
  secret: string,
): Promise<ConfirmedPairing> {
  const { rows } = await tx.query<ConfirmedPairing>(CONFIRMED_PAIRING_SQL, [
    hashSecret(secret),
  ]);
  const pairing = rows[0];

  enforceTrue(pairing, apiError(404), "unknown or unconfirmed pairing");

  return pairing;
}

async function spendPairing(tx: PgPool, pairingId: string): Promise<void> {
  const spent = await tx.query(
    `UPDATE lore.pairings SET claimed_at = now()
     WHERE id = $1 AND claimed_at IS NULL RETURNING id`,
    [pairingId],
  );

  enforceTrue(spent.rows.length > 0, apiError(404), "pairing already claimed");
}

async function mintFor(
  tx: PgPool,
  pairing: ConfirmedPairing,
  person: { githubId: number; generation: number },
): Promise<ClaimedSession> {
  const from = await readConfirmingSession(tx, pairing.confirmedSessionId);
  const expiresAt = await nextSessionExpiry(tx);
  const minted = await mintPairingToken(tx, from, {
    clientKind: pairing.clientKind,
    expiresAt,
    ...person,
  });

  return { token: minted.token, expiresAt, user: claimedUser(from) };
}

function claimedUser(from: ConfirmingSession): ClaimedSession["user"] {
  return {
    login: from.login,
    name: from.display_name,
    avatarUrl: from.avatar_url,
  };
}

async function readConfirmingSession(
  tx: PgPool,
  sessionId: string,
): Promise<ConfirmingSession> {
  const { rows } = await tx.query<ConfirmingSession>(
    `SELECT login, display_name, avatar_url, repos, github_repo_ids, scopes
     FROM pipeline.api_tokens WHERE id = $1`,
    [sessionId],
  );
  const from = rows[0];

  enforceTrue(from, apiError(401), "confirming session is gone");

  return from;
}

async function nextSessionExpiry(tx: PgPool): Promise<Date> {
  const { rows } = await tx.query<{ value: string }>(
    `SELECT value FROM lore.settings WHERE key = $1`,
    [SESSION_LENGTH_KEY],
  );

  return new Date(Date.now() + sessionLengthMs(rows[0]?.value));
}

function mintPairingToken(
  tx: PgPool,
  from: ConfirmingSession,
  opts: {
    clientKind: string;
    expiresAt: Date;
    githubId: number;
    generation: number;
  },
) {
  return mintApiToken(tx, {
    name: `${opts.clientKind} session ${from.login}`,
    scopes: from.scopes,
    createdBy: from.login,
    expiresAt: opts.expiresAt,
    kind: "user",
    user: buildMintedUser(from, opts.githubId, opts.generation),
  });
}

function buildMintedUser(
  from: ConfirmingSession,
  githubId: number,
  generation: number,
) {
  return {
    login: from.login,
    displayName: from.display_name,
    avatarUrl: from.avatar_url,
    repos: from.repos,
    repoIds: from.github_repo_ids ?? undefined,
    githubId,
    generation,
  };
}
