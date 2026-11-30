import { createHash } from "node:crypto";
import { describe, it, expect, vi } from "vitest";
import type { Pool } from "pg";
import {
  availablePairingsRoute,
  confirmPairingRoute,
  createPairingRoute,
  lookupPairingRoute,
} from "./pairings.js";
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

describe("GET /api/auth/pairings/available", () => {
  it("tells a client with no credential whether pairing sign-in is on, by whether the OAuth sign-in is configured", async () => {
    const oauth = {
      clientId: "id",
      clientSecret: "secret",
      apiUrl: "https://api.example.com",
      uiUrl: undefined,
      org: undefined,
      orgs: [],
    };
    const answer = async (config: typeof oauth | null) => {
      const res = await serve([availablePairingsRoute(() => config)]).inject({
        method: "GET",
        url: "/api/auth/pairings/available",
      });

      return { status: res.statusCode, body: JSON.parse(res.payload) };
    };

    expect({
      on: await answer(oauth),
      off: await answer(null),
    }).toEqual({
      on: { status: 200, body: { available: true } },
      off: { status: 200, body: { available: false } },
    });
  });
});

describe("GET /api/auth/pairings/{code}", () => {
  it("tells a signed-in person the kind of client and when it asked, for an open pairing, and refuses an unknown or expired code", async () => {
    const createdAt = new Date("2026-11-25T10:00:00.000Z");
    const expiresAt = new Date("2026-11-25T10:10:00.000Z");
    const query = vi
      .fn()
      .mockResolvedValueOnce({
        rows: [
          {
            code: "ABCD2345",
            clientKind: "vscode-extension",
            createdAt,
            expiresAt,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });
    const server = serve([
      lookupPairingRoute(() => ({ query }) as unknown as Pool),
    ]);
    const ask = async (code: string) => {
      const res = await server.inject({
        method: "GET",
        url: `/api/auth/pairings/${code}`,
        headers: { [PRINCIPAL_HEADER]: userPrincipal(["acme/app"]) },
      });

      return { status: res.statusCode, body: JSON.parse(res.payload) };
    };
    const found = await ask("abcd2345");
    const missing = await ask("ZZZZ2222");

    expect({
      found,
      missing: missing.status,
      params: query.mock.calls[0][1],
    }).toEqual({
      found: {
        status: 200,
        body: {
          code: "ABCD2345",
          client_kind: "vscode-extension",
          created_at: createdAt.toISOString(),
          expires_at: expiresAt.toISOString(),
        },
      },
      missing: 404,
      params: ["ABCD2345"],
    });
    expect(query.mock.calls[0][0]).toMatch(/confirmed_at IS NULL/);
    expect(query.mock.calls[0][0]).toMatch(/expires_at > now\(\)/);
  });
});
