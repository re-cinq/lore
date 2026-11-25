import { createHash } from "node:crypto";
import { describe, it, expect, vi } from "vitest";
import type { Pool } from "pg";
import { confirmPairingRoute, createPairingRoute } from "./pairings.js";
import { PRINCIPAL_HEADER, serve, userPrincipal } from "./auth-test-server.js";

describe("POST /api/auth/pairings", () => {
  it("answers a code and a secret without credentials and stores only the secret's hash", async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [{ expiresAt: new Date("2026-11-25T10:10:00.000Z") }],
    });
    const server = serve([
      createPairingRoute(() => ({ query }) as unknown as Pool),
    ]);

    const res = await server.inject({
      method: "POST",
      url: "/api/auth/pairings",
      payload: { client_kind: "mcp" },
    });
    const body = JSON.parse(res.payload);
    const [sql, params] = query.mock.calls[0];

    expect({
      status: res.statusCode,
      codeOk: /^[A-Z0-9]{8}$/.test(body.code),
      secretOk: body.secret.length >= 32,
      sql10min: sql.includes("interval '10 minutes'"),
    }).toEqual({ status: 201, codeOk: true, secretOk: true, sql10min: true });
    expect(params).toEqual([
      body.code,
      createHash("sha256").update(body.secret).digest("hex"),
      "mcp",
    ]);
  });
});

describe("POST /api/auth/pairings/confirm", () => {
  it("records the confirming person's session and generation on the unexpired, unconfirmed pairing with that code", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ generation: 3 }] })
      .mockResolvedValueOnce({ rows: [{ id: "pairing-1" }] });
    const server = serve([
      confirmPairingRoute(() => ({ query }) as unknown as Pool),
    ]);
    const principal = JSON.parse(userPrincipal(["acme/app"]));

    principal.user.sessionId = "session-1";

    const res = await server.inject({
      method: "POST",
      url: "/api/auth/pairings/confirm",
      headers: { [PRINCIPAL_HEADER]: JSON.stringify(principal) },
      payload: { code: "abcd2345" },
    });
    const [sql, params] = query.mock.calls[1];

    expect({ status: res.statusCode, params }).toEqual({
      status: 200,
      params: ["ABCD2345", "session-1", 4242, 3],
    });
    expect(sql).toMatch(/confirmed_at IS NULL/);
    expect(sql).toMatch(/expires_at > now\(\)/);
  });
});
