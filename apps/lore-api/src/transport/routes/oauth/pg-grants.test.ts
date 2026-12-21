import { randomInt, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import {
  probeTestDatabase,
  testDatabase,
} from "@re-cinq/lore-shared/lib/test-database.js";
import { resolveTokenScopes } from "../../http/auth.js";
import { hashToken } from "../../../work/tokens/mint-token.js";
import { pgOAuthAuthorizations } from "../../../work/oauth/authorizations.js";
import { registerClient } from "../../../work/oauth/oauth-clients.js";
import type { IssuedTokens } from "../../../work/oauth/grants.js";
import { deleteExpiredSessionTokens } from "../../../work/auth/user-session-tokens.js";
import { pgOAuthGrants } from "./pg-grants.js";

const AUDIENCE = "https://lore-mcp.example.com/mcp";
const TEST_DB = testDatabase();

async function pgAvailable(): Promise<{ ok: boolean; why: string }> {
  const probe = new Pool({ ...TEST_DB.config, connectionTimeoutMillis: 1000 });

  try {
    const { rows } = await probe.query<{ present: boolean }>(
      `SELECT to_regclass('lore.oauth_refresh_spent') IS NOT NULL AS present`,
    );

    return rows[0]?.present
      ? { ok: true, why: "" }
      : { ok: false, why: "migration 0168 is not applied" };
  } catch (err) {
    return { ok: false, why: `unreachable: ${(err as Error).message}` };
  } finally {
    await probe.end();
  }
}

const pgProbe = await probeTestDatabase(TEST_DB, pgAvailable);
const pgReady = pgProbe.ok;
const pool = new Pool(TEST_DB.config);

afterAll(() => pool.end());

describe("the gateway grant SQL is actually exercised", () => {
  it(
    pgReady
      ? "runs against a migrated Postgres"
      : `SKIPPED, ${pgProbe.why} (the in-memory grants prove nothing about the SQL)`,
    () => {
      expect(pgReady || process.env.LORE_REQUIRE_PG_CONTRACT !== "1").toBe(
        true,
      );
    },
  );
});

const grants = pgOAuthGrants(() => pool);

async function newClient(): Promise<string> {
  const { clientId } = await registerClient(pool, {
    name: "Claude Code",
    redirectUris: ["http://localhost/callback"],
  });

  return clientId;
}

async function started(clientId: string): Promise<IssuedTokens> {
  const githubId = randomInt(1_000_000, 2_000_000_000);
  const outcome = await grants.start({
    clientId,
    audience: AUDIENCE,
    signedIn: {
      returnUrl: "https://lore-api.example/api/oauth/github-return",
      grant: {
        githubId,
        login: `person-${githubId}`,
        name: "A person",
        avatarUrl: "",
        scopes: ["admin"],
        repos: [],
      },
      generation: 0,
      encryptedTokens: "sealed-github-pair",
    },
  });

  return outcome as IssuedTokens;
}

interface Row {
  id: string;
  audience: string;
  client: string;
  revoked: boolean;
  pair: boolean;
}

async function rowOf(accessToken: string): Promise<Row | undefined> {
  const { rows } = await pool.query<Row>(
    `SELECT t.id, t.audience, t.oauth_client_id AS client, t.revoked_at IS NOT NULL AS revoked,
            EXISTS (SELECT 1 FROM pipeline.user_session_tokens s WHERE s.token_id = t.id) AS pair
       FROM pipeline.api_tokens t WHERE t.token_hash = $1`,
    [hashToken(accessToken)],
  );

  return rows[0];
}

function refresh(clientId: string, refreshToken: string) {
  return grants.refresh({ clientId, refreshToken, audience: AUDIENCE });
}

describe.skipIf(!pgReady)("gateway grants, on Postgres", () => {
  it("mints a user row with the gateway as its audience and the client, holding the GitHub pair, which lore-api's bearer check refuses for that audience alone", async () => {
    const clientId = await newClient();
    const tokens = await started(clientId);
    const row = await rowOf(tokens.accessToken);
    const scopes = await resolveTokenScopes(pool, tokens.accessToken);

    await pool.query(
      `UPDATE pipeline.api_tokens SET audience = NULL WHERE id = $1`,
      [row?.id],
    );

    expect({
      row,
      scopes,
      withoutAudience: await resolveTokenScopes(pool, tokens.accessToken),
      expiresIn: tokens.expiresIn,
    }).toEqual({
      row: expect.objectContaining({
        audience: AUDIENCE,
        client: clientId,
        revoked: false,
        pair: true,
      }),
      scopes: null,
      withoutAudience: ["admin"],
      expiresIn: 3600,
    });
  });

  it("moves a refresh onto the same row: the old access token is gone and the GitHub pair stays", async () => {
    const clientId = await newClient();
    const first = await started(clientId);
    const before = await rowOf(first.accessToken);
    const next = (await refresh(clientId, first.refreshToken)) as IssuedTokens;

    expect({
      old: await rowOf(first.accessToken),
      current: await rowOf(next.accessToken),
    }).toEqual({ old: undefined, current: before });
  });

  it("revokes the row and ends the grant when a spent refresh token comes back", async () => {
    const clientId = await newClient();
    const first = await started(clientId);
    const next = (await refresh(clientId, first.refreshToken)) as IssuedTokens;
    const reused = await refresh(clientId, first.refreshToken);
    const latest = await refresh(clientId, next.refreshToken);

    expect({
      reused,
      latest,
      revoked: (await rowOf(next.accessToken))?.revoked,
    }).toEqual({
      reused: "invalid_grant",
      latest: "invalid_grant",
      revoked: true,
    });
  });

  it("refuses a refresh once the person's session row was revoked, as removing the person does", async () => {
    const clientId = await newClient();
    const first = await started(clientId);

    await pool.query(
      `UPDATE pipeline.api_tokens SET revoked_at = now() WHERE token_hash = $1`,
      [hashToken(first.accessToken)],
    );

    expect(await refresh(clientId, first.refreshToken)).toBe("invalid_grant");
  });

  it("keeps the GitHub pair of a grant whose access token lapsed while the grant runs", async () => {
    const clientId = await newClient();
    const first = await started(clientId);

    await pool.query(
      `UPDATE pipeline.api_tokens SET expires_at = now() - interval '1 minute' WHERE token_hash = $1`,
      [hashToken(first.accessToken)],
    );
    await deleteExpiredSessionTokens(pool);

    expect((await rowOf(first.accessToken))?.pair).toBe(true);
  });

  it("deletes a client unused for 30 days on the next registration, unless a grant of it still runs", async () => {
    const idle = await newClient();
    const held = await newClient();

    await started(held);
    await pool.query(
      `UPDATE lore.oauth_clients SET created_at = now() - interval '31 days' WHERE client_id = ANY($1)`,
      [[idle, held]],
    );
    await newClient();
    const { rows } = await pool.query<{ client_id: string }>(
      `SELECT client_id FROM lore.oauth_clients WHERE client_id = ANY($1)`,
      [[idle, held]],
    );

    expect(rows.map((r) => r.client_id)).toEqual([held]);
  });

  it("binds a code to an approved request and lets it be taken once", async () => {
    const authorizations = pgOAuthAuthorizations(() => pool);
    const clientId = await newClient();
    const requestId = await authorizations.open({
      clientId,
      redirectUri: "http://localhost:5555/callback",
      codeChallenge: "c".repeat(43),
      resource: AUDIENCE,
      clientState: null,
    });
    const code = randomUUID();

    await authorizations.approve(requestId);
    await authorizations.bindCode(requestId, code);
    const first = await authorizations.takeCode(code);
    const second = await authorizations.takeCode(code);

    expect([first?.clientId, second]).toEqual([clientId, undefined]);
  });

  it("serves a token the gateway got in exchange as the person, until a refresh replaces its subject", async () => {
    const clientId = await newClient();
    const first = await started(clientId);
    const exchanged = await grants.exchange({
      subjectToken: first.accessToken,
      audience: AUDIENCE,
    });
    const token = typeof exchanged === "string" ? "" : exchanged.accessToken;
    const before = await resolveTokenScopes(pool, token);

    await refresh(clientId, first.refreshToken);

    expect({
      before,
      after: await resolveTokenScopes(pool, token),
      otherAudience: await grants.exchange({
        subjectToken: first.accessToken,
        audience: "https://other.example/mcp",
      }),
    }).toEqual({
      before: ["admin"],
      after: null,
      otherAudience: "invalid_grant",
    });
  });
});
