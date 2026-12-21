import pg from "pg";
import { describe, it, expect, vi } from "vitest";
import {
  cookieOf,
  queuedClient,
} from "../work/assembly-line-station/live-socket.fixtures.js";
import {
  announceSessionEnded,
  onSessionEnded,
} from "../work/auth/session-ended.js";
import { OLDEST_SERVED_ADAPTER } from "@re-cinq/lore-shared/oldest-served-adapter.js";
import { buildServer } from "./build-server.js";

describe("lore-api request-error logging (#1324)", () => {
  it("names an unexpected route throw on the console instead of 500ing anonymously", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const server = buildServer(() => null);

    server.route({
      method: "GET",
      path: "/boom",
      handler: () => {
        throw new Error("pool exhausted");
      },
    });

    try {
      const res = await server.inject({ method: "GET", url: "/boom" });

      expect(res.statusCode).toBe(500);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringMatching(/\[http\] GET \/boom 500 .*pool exhausted/s),
      );
    } finally {
      errorSpy.mockRestore();
      await server.stop();
    }
  });
});

describe("buildServer without a mirror lookup", () => {
  it("hands PUT /probe naming acme/public to its handler unchanged", async () => {
    const server = buildServer(() => null);
    const seen: unknown[] = [];

    server.route({
      method: "PUT",
      path: "/probe",
      options: { auth: false },
      handler: (request) => (seen.push(request.payload), { ok: true }),
    });
    const res = await server.inject({
      method: "PUT",
      url: "/probe",
      payload: { repo: "acme/public" },
    });

    await server.stop();

    expect({ status: res.statusCode, seen }).toEqual({
      status: 200,
      seen: [{ repo: "acme/public" }],
    });
  });
});

describe("buildServer session-end wiring", () => {
  it("closes a session's live socket when that session ends", async () => {
    const fixedNow = new Date("2026-11-22T10:00:00.000Z");

    vi.useFakeTimers({ now: fixedNow, toFake: ["Date"] });
    const pool = sessionPool("row-1", fixedNow);
    const server = buildServer(() => pool);

    try {
      await server.start();
      const client = queuedClient(
        Number(server.info.port),
        "/api/ws",
        cookieOf("tok-1"),
      );

      await client.open();
      const closed = client.closed();

      announceSessionEnded("row-1");

      expect(await closed).toBe(4401);
    } finally {
      await server.stop();
      await pool.end();
      vi.useRealTimers();
    }
  });

  it("stops listening for ended sessions and upgrades once the server stops", async () => {
    const server = buildServer(() => null);
    const before = server.listener.listenerCount("upgrade");
    const heard = vi.fn();
    const probe = onSessionEnded(heard);

    await server.stop();
    announceSessionEnded("row-1");
    probe();

    expect({
      removedUpgrades: before - server.listener.listenerCount("upgrade"),
      heard: heard.mock.calls,
    }).toEqual({
      removedUpgrades: 1,
      heard: [["row-1"]],
    });
  });
});

function sessionPool(sessionId: string, now: Date): pg.Pool {
  const pool = new pg.Pool();

  vi.spyOn(pool, "query").mockImplementation(async () => ({
    command: "UPDATE",
    rowCount: 1,
    oid: 0,
    fields: [],
    rows: [
      {
        id: sessionId,
        scopes: ["read"],
        kind: "user",
        login: "ana",
        displayName: "Ana",
        avatarUrl: null,
        repos: [],
        github_id: 42,
        githubRepoId: null,
        membership_checked_at: now,
        reposRefreshedAt: now,
        encryptedTokens: null,
        startedAt: now,
        expiresAt: null,
      },
    ],
  }));

  return pool;
}

describe("buildServer route authentication", () => {
  const SELF_AUTHENTICATING_ROUTES = [
    "get /api/auth/callback",
    "get /api/auth/login",
    "get /api/auth/pairings/available",
    "get /api/oauth/authorize",
    "get /api/oauth/github-return",
    "post /api/auth/pairings",
    "post /api/auth/pairings/claim",
    "post /api/auth/redeem",
    "post /api/floor/assembly-lines/{lineId}/start",
    "post /api/floor/git-credential",
    "post /api/oauth/authorize",
    "post /api/oauth/register",
    "post /api/oauth/token",
    "post /api/webhook/github",
    "post /api/webhook/github-app",
    "post /api/webhook/incident",
    "post /api/webhook/slack",
    "post /api/webhook/slack-events",
  ];

  it("registers every /api/* route outside /api/plans with the bearer-scope strategy, except the listed routes registered auth: false", () => {
    const apiRoutes = buildServer(() => null)
      .table()
      .filter((r) => r.path.startsWith("/api/"))
      .filter((r) => !r.path.startsWith("/api/plans"));
    const unguarded = apiRoutes.filter(
      (r) => !r.settings.auth?.strategies?.includes("bearer-scope"),
    );

    expect(unguarded.map((r) => `${r.method} ${r.path}`).sort()).toEqual(
      SELF_AUTHENTICATING_ROUTES,
    );
    expect(unguarded.map((r): unknown => r.settings.auth)).toEqual(
      SELF_AUTHENTICATING_ROUTES.map(() => false),
    );
  });
});

describe("buildServer oldest adapter header (specs/npx-install FR-033)", () => {
  async function headerOf(url: string, authorization?: string) {
    const server = buildServer(() => null);

    server.route({
      method: "GET",
      path: "/api/probe-ok",
      options: { auth: false },
      handler: () => ({ ok: true }),
    });
    const res = await server.inject({
      method: "GET",
      url,
      headers: authorization ? { authorization } : {},
    });

    await server.stop();

    return {
      status: res.statusCode,
      oldest: res.headers["x-lore-oldest-adapter"],
    };
  }

  it("names the oldest served release on a 200 answer of /api/*", async () => {
    expect(await headerOf("/api/probe-ok")).toEqual({
      status: 200,
      oldest: OLDEST_SERVED_ADAPTER,
    });
  });

  it("names the oldest served release on a 401 answer of /api/*", async () => {
    expect(await headerOf("/api/agent-stats")).toEqual({
      status: 401,
      oldest: OLDEST_SERVED_ADAPTER,
    });
  });

  it("names the oldest served release on a 404 answer of /api/*", async () => {
    expect(await headerOf("/api/no-such-route", "Bearer x")).toMatchObject({
      oldest: OLDEST_SERVED_ADAPTER,
    });
  });

  it("sets no header on /healthz, which is no /api/* route", async () => {
    expect((await headerOf("/healthz")).oldest).toBeUndefined();
  });
});
