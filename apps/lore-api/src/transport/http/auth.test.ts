import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { secretEquals } from "@re-cinq/lore-shared/lib/secret-equals.js";
import {
  rateLimit,
  rateWindowCount,
  resolveTokenScopes,
  validateClientToken,
} from "./auth.js";

vi.mock("@re-cinq/lore-shared/lib/secret-equals.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@re-cinq/lore-shared/lib/secret-equals.js")
    >();

  return { secretEquals: vi.fn(actual.secretEquals) };
});

vi.mock("./gateway-principal.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./gateway-principal.js")>();

  return {
    ...actual,
    gatewayPrincipal: vi.fn(actual.gatewayPrincipal),
  };
});

const originalEnv = { ...process.env };
const ALL_SCOPES = ["read", "write", "task", "webhook", "admin"];
const sha256 = (token: string) =>
  createHash("sha256").update(token).digest("hex");

describe("rateLimit", () => {
  useRateLimitSafeClock();

  it("allows requests up to the bucket limit then blocks the next", () => {
    for (let i = 0; i < 30; i++) {
      expect(rateLimit("webhook")).toBe(true);
    }
    expect(rateLimit("webhook")).toBe(false);
  });

  it("allows requests again once the 60s window slides past", () => {
    for (let i = 0; i < 30; i++) {
      rateLimit("webhook");
    }
    expect(rateLimit("webhook")).toBe(false);
    vi.setSystemTime(Date.now() + 61_000);
    expect(rateLimit("webhook")).toBe(true);
  });

  it("gives each principal its own window, so one spending its budget leaves another's untouched", () => {
    for (let i = 0; i < 30; i++) {
      rateLimit("webhook", "ip:203.0.113.1");
    }

    expect({
      first: rateLimit("webhook", "ip:203.0.113.1"),
      second: rateLimit("webhook", "ip:203.0.113.2"),
      anonymous: rateLimit("webhook"),
    }).toEqual({ first: false, second: true, anonymous: true });
  });

  it("evicts the windows of principals that went idle, so the table stays bounded", () => {
    for (let i = 0; i < 500; i++) {
      rateLimit("default", `ip:198.51.100.${i}`);
    }
    const before = rateWindowCount();

    vi.setSystemTime(Date.now() + 61_000);

    for (let i = 0; i < 1000; i++) {
      rateLimit("default", "ip:203.0.113.9");
    }

    expect({ before: before >= 500, after: rateWindowCount() }).toEqual({
      before: true,
      after: 1,
    });
  });
});

describe("resolveTokenScopes", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = "legacy-full-access";
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("resolves the legacy ingest token to all scopes with no token lookup, only the use record", async () => {
    const pool = makePool();

    pool.query.mockImplementation(async () => ({ rows: [] }));

    expect(
      await resolveTokenScopes(pool as never, "legacy-full-access"),
    ).toEqual(ALL_SCOPES);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls[0][0]).toMatch(/shared_token_uses/);
  });

  it("compares the bearer with LORE_INGEST_TOKEN through the constant-time secretEquals", async () => {
    await resolveTokenScopes(null, "presented-bearer");

    expect(secretEquals).toHaveBeenCalledWith(
      "presented-bearer",
      "legacy-full-access",
    );
  });

  it("looks up a bearer that only starts with LORE_INGEST_TOKEN in the DB instead of granting full access", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [] });

    expect(
      await resolveTokenScopes(pool as never, "legacy-full-access-and-more"),
    ).toBeNull();
    expect(pool.query).toHaveBeenCalled();
  });

  it("returns null for a non-legacy token when the pool is null", async () => {
    expect(await resolveTokenScopes(null, "other")).toBeNull();
  });

  it("returns the token's scopes on a DB hit, looked up by sha256 hash", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [{ scopes: ["read", "write"] }] });
    expect(await resolveTokenScopes(pool as never, "client-token")).toEqual([
      "read",
      "write",
    ]);
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining("pipeline.api_tokens"),
      [sha256("client-token")],
    );
  });

  it("returns null when the token matches no active row", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [] });
    expect(await resolveTokenScopes(pool as never, "revoked")).toBeNull();
  });

  it("throws when the DB lookup throws", async () => {
    const pool = makePool();

    pool.query.mockRejectedValue(new Error("db down"));
    await expect(
      resolveTokenScopes(pool as never, "client-token"),
    ).rejects.toThrow("db down");
  });
});

describe("resolveTokenScopes with no shared admin token in the environment", () => {
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("resolves no bearer as the shared admin token when LORE_INGEST_TOKEN is unset or empty, the former token and the empty bearer included", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [] });
    delete process.env.LORE_INGEST_TOKEN;
    const unset = await resolveTokenScopes(pool as never, "legacy-full-access");

    process.env.LORE_INGEST_TOKEN = "";
    const empty = await resolveTokenScopes(pool as never, "legacy-full-access");
    const emptyBearer = await resolveTokenScopes(pool as never, "");
    const statements = pool.query.mock.calls.map(([sql]) => String(sql));

    expect({
      unset,
      empty,
      emptyBearer,
      useRecorded: statements.some((sql) => /shared_token_uses/.test(sql)),
    }).toEqual({
      unset: null,
      empty: null,
      emptyBearer: null,
      useRecorded: false,
    });
  });
});

describe("validateClientToken", () => {
  beforeEach(() => {
    delete process.env.LORE_INGEST_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("grants access when the token carries the required scope", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [{ scopes: ["read", "write"] }] });
    expect(await validateClientToken(pool as never, "t", "write")).toBe(true);
  });

  it("grants access to any scope when the token has admin", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [{ scopes: ["admin"] }] });
    expect(await validateClientToken(pool as never, "t", "webhook")).toBe(true);
  });

  it("denies access when the token lacks the required scope", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [{ scopes: ["read"] }] });
    expect(await validateClientToken(pool as never, "t", "write")).toBe(false);
  });

  it("denies access when the token resolves to no scopes", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [] });
    expect(await validateClientToken(pool as never, "unknown", "read")).toBe(
      false,
    );
  });

  it("denies a visit's gateway token, so healthz withholds organisation health", async () => {
    const visitToken = `${Buffer.from('{"alg":"EdDSA"}').toString("base64url")}.b.c`;
    const gateway = await import("./gateway-principal.js");

    vi.mocked(gateway.gatewayPrincipal).mockResolvedValue({
      ok: true,
      scopes: ["read", "write"],
      gateway: { run: "r1", repo: "o/n" },
    } as never);
    expect(await validateClientToken(null, visitToken, "read")).toBe(false);
  });
});
