// The clients registered for the MCP gateway's sign-in (ADR-057 section 4), one row of lore.oauth_clients each. A client holds no secret, so nothing secret is stored.

import { randomBytes } from "node:crypto";

interface Db {
  query: <R>(sql: string, params: unknown[]) => Promise<{ rows: R[] }>;
}

export interface RegisteredClient {
  clientId: string;
  createdAt: Date;
}

const INSERT = `INSERT INTO lore.oauth_clients (client_id, client_name, redirect_uris)
  VALUES ($1, $2, $3)
  RETURNING created_at AS "createdAt"`;

// A client no sign-in has used for 30 days goes, unless one of its grants is still running (ADR-057 section 4).
const SWEEP_UNUSED = `DELETE FROM lore.oauth_clients c
  WHERE COALESCE(c.last_used_at, c.created_at) < now() - interval '30 days'
    AND NOT EXISTS (SELECT 1 FROM lore.oauth_grants g WHERE g.client_id = c.client_id AND g.ends_at > now())`;

/** Stores a client under a fresh, unguessable id and answers the id; registering also sweeps the clients nobody used for 30 days. */
export async function registerClient(
  db: Db,
  client: { name: string; redirectUris: string[] },
): Promise<RegisteredClient> {
  const clientId = randomBytes(18).toString("base64url");

  await db.query(SWEEP_UNUSED, []);
  const { rows } = await db.query<{ createdAt: Date }>(INSERT, [
    clientId,
    client.name,
    client.redirectUris,
  ]);

  return { clientId, createdAt: rows[0].createdAt };
}

export interface KnownClient {
  name: string;
  redirectUris: string[];
}

const FIND = `UPDATE lore.oauth_clients SET last_used_at = now()
  WHERE client_id = $1
  RETURNING client_name AS name, redirect_uris AS "redirectUris"`;

/** The client with this id, marked as used now so the sweep keeps it; undefined for an unknown id. */
export async function findClient(
  db: Db,
  clientId: string,
): Promise<KnownClient | undefined> {
  const { rows } = await db.query<KnownClient>(FIND, [clientId]);

  return rows[0];
}
