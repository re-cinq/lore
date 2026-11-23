import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHmac } from "node:crypto";
import type { Pool } from "pg";
import { buildServer } from "../../../app/build-server.js";
import { useRateLimitSafeClock } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const SECRET = "hook-secret";
const REVOKED_PERSON = 4242;
const originalEnv = { ...process.env };

function recordingPool(): { statements: string[]; pool: Pool } {
  const statements: string[] = [];
  const pool = {
    query: (sql: unknown) => {
      statements.push(String(sql));

      return Promise.resolve({ rows: [] });
    },
  } as unknown as Pool;

  return { statements, pool };
}

function signed(body: string, secret = SECRET): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

function deliver(
  body: string,
  headers: Record<string, string>,
  pool: Pool | null,
) {
  return buildServer(() => pool).inject({
    method: "POST",
    url: "/api/webhook/github",
    headers,
    payload: body,
  });
}

function revocationBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    action: "revoked",
    sender: { id: REVOKED_PERSON, login: "ada" },
    ...overrides,
  });
}

function revocationWrites(statements: string[]): string[] {
  return statements.filter(
    (sql) =>
      sql.includes("pg_advisory_xact_lock") ||
      sql.includes("pipeline.person_generations") ||
      sql.includes("pipeline.user_session_tokens") ||
      sql.includes("UPDATE pipeline.api_tokens"),
  );
}

describe("POST /api/webhook/github github_app_authorization revocation refusals (FR-018)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_WEBHOOK_SECRET = SECRET;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("revokes the sender's access for a signed github_app_authorization revoked delivery", async () => {
    const { statements, pool } = recordingPool();
    const body = revocationBody();

    const res = await deliver(
      body,
      {
        "x-hub-signature-256": signed(body),
        "x-github-event": "github_app_authorization",
        "x-github-delivery": "d-revoke",
      },
      pool,
    );

    expect({
      status: res.statusCode,
      revoked: revocationWrites(statements).length > 0,
    }).toEqual({ status: 202, revoked: true });
  });

  it("answers 401 and revokes nothing for a github_app_authorization revoked delivery that carries no signature", async () => {
    const { statements, pool } = recordingPool();

    const res = await deliver(
      revocationBody(),
      { "x-github-event": "github_app_authorization" },
      pool,
    );

    expect({
      status: res.statusCode,
      writes: revocationWrites(statements),
    }).toEqual({ status: 401, writes: [] });
  });

  it("answers 401 and revokes nothing for a github_app_authorization revoked delivery whose signature does not match the secret", async () => {
    const { statements, pool } = recordingPool();
    const body = revocationBody();

    const res = await deliver(
      body,
      {
        "x-hub-signature-256": signed(body, "not-the-secret"),
        "x-github-event": "github_app_authorization",
      },
      pool,
    );

    expect({
      status: res.statusCode,
      writes: revocationWrites(statements),
    }).toEqual({ status: 401, writes: [] });
  });

  it("revokes nothing for a signed delivery of another event that carries action revoked and a sender", async () => {
    const { statements, pool } = recordingPool();
    const body = revocationBody();

    const res = await deliver(
      body,
      {
        "x-hub-signature-256": signed(body),
        "x-github-event": "installation",
        "x-github-delivery": "d-installation",
      },
      pool,
    );

    expect({
      status: res.statusCode,
      writes: revocationWrites(statements),
    }).toEqual({ status: 202, writes: [] });
  });

  it("revokes nothing for a signed github_app_authorization delivery whose action is not revoked or whose sender id is missing or not a number", async () => {
    const outcomes: Array<{ status: number; writes: string[] }> = [];

    for (const body of [
      revocationBody({ action: "created" }),
      revocationBody({ sender: { id: String(REVOKED_PERSON) } }),
      revocationBody({ sender: undefined }),
    ]) {
      const { statements, pool } = recordingPool();
      const res = await deliver(
        body,
        {
          "x-hub-signature-256": signed(body),
          "x-github-event": "github_app_authorization",
          "x-github-delivery": "d-malformed",
        },
        pool,
      );

      outcomes.push({
        status: res.statusCode,
        writes: revocationWrites(statements),
      });
    }

    expect(outcomes).toEqual([
      { status: 202, writes: [] },
      { status: 202, writes: [] },
      { status: 202, writes: [] },
    ]);
  });

  it("answers 500, never 202, when the database fails while revoking a signed github_app_authorization revoked delivery", async () => {
    const pool = {
      query: (sql: unknown) =>
        String(sql).includes("pg_advisory_xact_lock") ||
        String(sql).includes("pipeline.person_generations")
          ? Promise.reject(new Error("connection terminated"))
          : Promise.resolve({ rows: [] }),
    } as unknown as Pool;
    const body = revocationBody();

    const res = await deliver(
      body,
      {
        "x-hub-signature-256": signed(body),
        "x-github-event": "github_app_authorization",
        "x-github-delivery": "d-revoke-fails",
      },
      pool,
    );

    expect(res.statusCode).toBe(500);
  });

  it("answers 503, never 202, when no database pool is available for a signed github_app_authorization revoked delivery", async () => {
    const body = revocationBody();

    const res = await deliver(
      body,
      {
        "x-hub-signature-256": signed(body),
        "x-github-event": "github_app_authorization",
        "x-github-delivery": "d-no-pool",
      },
      null,
    );

    expect({ status: res.statusCode, body: res.result }).toEqual({
      status: 503,
      body: { error: "database unavailable" },
    });
  });
});
