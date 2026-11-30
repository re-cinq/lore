import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHmac } from "node:crypto";
import type { Pool } from "pg";
import { buildServer } from "../../../app/build-server.js";
import { useRateLimitSafeClock } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { onSessionEnded } from "../../../work/auth/session-ended.js";
import { MAX_SERVER_BODY_BYTES } from "@re-cinq/lore-shared/http/body-limits.js";

const PRIMARY = "app-primary";
const PREVIOUS = "app-previous";
const originalEnv = { ...process.env };

function recordingPool() {
  const statements: string[] = [];
  const pool = {
    query: (sql: unknown) => {
      statements.push(String(sql));

      return Promise.resolve({ rows: [] });
    },
  } as unknown as Pool;

  return { statements, pool };
}

function signed(body: string, secret: string): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

function deliver(
  body: string,
  signature: string | undefined,
  pool: Pool,
  event = "github_app_authorization",
) {
  return buildServer(() => pool).inject({
    method: "POST",
    url: "/api/webhook/github-app",
    headers: {
      "x-github-event": event,
      "x-github-delivery": "d1",
      ...(signature ? { "x-hub-signature-256": signature } : {}),
    },
    payload: body,
  });
}

const BODY = JSON.stringify({ action: "revoked", sender: { id: 4242 } });

describe("POST /api/webhook/github-app", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.GITHUB_APP_WEBHOOK_SECRET = PRIMARY;
    process.env.GITHUB_APP_WEBHOOK_SECRET_PREVIOUS = PREVIOUS;
    process.env.LORE_WEBHOOK_SECRET = "repo-secret";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("accepts a revocation signed with the previous secret and revokes the sender", async () => {
    const { statements, pool } = recordingPool();
    const res = await deliver(BODY, signed(BODY, PREVIOUS), pool);

    expect(res.statusCode).toBe(202);
    expect(
      statements.some((sql) => sql.includes("pipeline.user_session_tokens")),
    ).toBe(true);
  });

  it("refuses a delivery signed with the repository webhook secret and writes nothing", async () => {
    const { statements, pool } = recordingPool();
    const res = await deliver(BODY, signed(BODY, "repo-secret"), pool);

    expect(res.statusCode).toBe(401);
    expect(statements).toEqual([]);
  });

  it("refuses a body that differs from the one the App secret signed and writes nothing", async () => {
    const { statements, pool } = recordingPool();
    const other = JSON.stringify({ action: "revoked", sender: { id: 9999 } });
    const res = await deliver(other, signed(BODY, PRIMARY), pool);

    expect(res.statusCode).toBe(401);
    expect(statements).toEqual([]);
  });

  it.each([
    ["a non-sha256 scheme", "sha1=" + "a".repeat(64)],
    ["a truncated digest", signed(BODY, PRIMARY).slice(0, 20)],
    ["a bare digest", signed(BODY, PRIMARY).slice("sha256=".length)],
  ])(
    "refuses a signature header with %s and writes nothing",
    async (_label, signature) => {
      const { statements, pool } = recordingPool();
      const res = await deliver(BODY, signature, pool);

      expect(res.statusCode).toBe(401);
      expect(statements).toEqual([]);
    },
  );

  it.each([
    ["a body that is not JSON", "{not-json", "github_app_authorization"],
    [
      "a sender id that is not a number",
      JSON.stringify({ action: "revoked", sender: { id: "4242" } }),
      "github_app_authorization",
    ],
    [
      "a delivery with no sender",
      JSON.stringify({ action: "revoked" }),
      "github_app_authorization",
    ],
    [
      "an action other than revoked",
      JSON.stringify({ action: "created", sender: { id: 4242 } }),
      "github_app_authorization",
    ],
    ["another event type", BODY, "installation"],
  ])(
    "revokes nobody for a correctly signed delivery with %s",
    async (_label, body, event) => {
      const { statements, pool } = recordingPool();
      const res = await deliver(body, signed(body, PRIMARY), pool, event);

      expect(res.statusCode).toBe(202);
      expect(res.result).toEqual({ revoked: false });
      expect(statements).toEqual([]);
    },
  );

  it("refuses a body over the server body limit and writes nothing", async () => {
    const { statements, pool } = recordingPool();
    const body = JSON.stringify({
      action: "revoked",
      sender: { id: 4242 },
      pad: "x".repeat(MAX_SERVER_BODY_BYTES),
    });
    const res = await deliver(body, signed(body, PRIMARY), pool);

    expect(res.statusCode).toBe(413);
    expect(statements).toEqual([]);
  });

  it("does not report a revocation accepted when the database fails", async () => {
    const pool = {
      query: () => Promise.reject(new Error("connection reset")),
      connect: () => Promise.reject(new Error("connection reset")),
    } as unknown as Pool;
    const res = await deliver(BODY, signed(BODY, PRIMARY), pool);

    expect(res.statusCode).toBe(500);
    expect(res.result).not.toEqual({ revoked: true });
  });

  it("refuses a valid revocation with 503 when no database is configured", async () => {
    const ended: string[] = [];
    const unsubscribe = onSessionEnded((id) => {
      ended.push(id);
    });
    const res = await buildServer(() => null).inject({
      method: "POST",
      url: "/api/webhook/github-app",
      headers: {
        "x-github-event": "github_app_authorization",
        "x-github-delivery": "d1",
        "x-hub-signature-256": signed(BODY, PRIMARY),
      },
      payload: BODY,
    });

    unsubscribe();

    expect(res.statusCode).toBe(503);
    expect(ended).toEqual([]);
  });

  it("serves the GITHUB_ORG organization when GITHUB_ORGS holds only commas and spaces", async () => {
    process.env.GITHUB_ORGS = " , ";
    process.env.GITHUB_ORG = "Acme";
    const recordedLogins: unknown[] = [];
    const pool = {
      query: (_sql: unknown, params: unknown[] = []) => {
        recordedLogins.push(params[1]);

        return Promise.resolve({
          rows: [
            {
              installation_id: params[0],
              account_login: params[1],
              account_type: params[2],
              repository_selection: params[3],
              suspended_at: params[4],
              installed_at: params[5],
              updated_at: params[5],
            },
          ],
        });
      },
    } as unknown as Pool;
    const statuses: number[] = [];

    for (const login of ["ACME", "globex"]) {
      const body = JSON.stringify({
        action: "created",
        installation: {
          id: 81111111,
          account: { login, type: "Organization" },
          repository_selection: "all",
        },
      });
      const res = await deliver(
        body,
        signed(body, PRIMARY),
        pool,
        "installation",
      );

      statuses.push(res.statusCode);
    }

    expect({ statuses, recordedLogins }).toEqual({
      statuses: [202, 202],
      recordedLogins: ["ACME"],
    });
  });
});
