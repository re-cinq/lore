import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { mintApiToken } from "../work/tokens/mint-token.js";
import { storedTokenHolder } from "../work/auth/stored-token-holder.js";

const REPO = "acme/stored-token-holder";

describe("storedTokenHolder never lends a stored token across people or from a dead session (FR-423, FR-424)", () => {
  let pool: pg.Pool;
  const tokenIds: string[] = [];

  beforeAll(() => {
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432"),
      database: process.env.LORE_DB_NAME || "lore_test",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
  });

  afterAll(async () => {
    await pool.query(
      `DELETE FROM pipeline.api_tokens WHERE id = ANY($1::uuid[])`,
      [tokenIds],
    );
    await pool.end();
  });

  async function pairingSession(githubId: number, name: string) {
    const minted = await mintApiToken(pool, {
      name,
      scopes: ["read"],
      createdBy: name,
      expiresAt: null,
      kind: "user",
      user: {
        login: name,
        displayName: name,
        avatarUrl: "",
        repos: [REPO],
        githubId,
      },
    });

    tokenIds.push(minted.row.id);

    return minted.row.id;
  }

  async function sessionWithStoredToken(githubId: number, name: string) {
    const id = await pairingSession(githubId, name);

    await pool.query(
      `INSERT INTO pipeline.user_session_tokens (token_id, encrypted_tokens) VALUES ($1, 'x')`,
      [id],
    );

    return id;
  }

  it("lends nothing to a pairing session of one person from another person's live session, an expired session, or a revoked session", async () => {
    const pairing = await pairingSession(880001, "holder-a-pairing");

    await sessionWithStoredToken(880002, "holder-b-web");
    const crossPerson = await storedTokenHolder(pool, pairing, 880001);

    const expired = await sessionWithStoredToken(880001, "holder-a-expired");

    await pool.query(
      `UPDATE pipeline.api_tokens SET expires_at = now() - interval '1 hour' WHERE id = $1`,
      [expired],
    );
    const afterExpired = await storedTokenHolder(pool, pairing, 880001);

    await pool.query(
      `UPDATE pipeline.api_tokens SET expires_at = NULL, revoked_at = now() WHERE id = $1`,
      [expired],
    );
    const afterRevoked = await storedTokenHolder(pool, pairing, 880001);

    expect({ crossPerson, afterExpired, afterRevoked }).toEqual({
      crossPerson: null,
      afterExpired: null,
      afterRevoked: null,
    });
  });
});
