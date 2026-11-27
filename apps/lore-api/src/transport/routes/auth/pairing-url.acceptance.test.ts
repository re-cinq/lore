import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

const ORIGINAL_ENV = { ...process.env };
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const FIXED_EXPIRES_AT = new Date("2026-11-26T10:10:00.000Z");

describe("Pairing URL on POST /api/auth/pairings (FR-417)", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      now: new Date("2026-11-26T10:00:00.000Z"),
      toFake: ["Date"],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    setPool(null as never);
    process.env = { ...ORIGINAL_ENV };
  });

  it("returns pair_url built from LORE_UI_URL when set and null when LORE_UI_URL is unset", async () => {
    const pool = createPairingPool();

    setPool(pool as never);
    const server = buildServer(() => pool as never);

    configureOAuthEnv("https://lore.example");
    const withUiReply = await server.inject({
      method: "POST",
      url: "/api/auth/pairings",
      payload: { client_kind: "mcp-server" },
    });
    const withUiBody = parsePayload(withUiReply.payload);

    configureOAuthEnv(undefined);
    const withoutUiReply = await server.inject({
      method: "POST",
      url: "/api/auth/pairings",
      payload: { client_kind: "mcp-server" },
    });
    const withoutUiBody = parsePayload(withoutUiReply.payload);

    expect({
      withUiStatus: withUiReply.statusCode,
      withUiPairUrl: withUiBody.pair_url,
      withoutUiStatus: withoutUiReply.statusCode,
      withoutUiPairUrl: withoutUiBody.pair_url,
    }).toEqual({
      withUiStatus: 201,
      withUiPairUrl: `https://lore.example/auth/pair?code=${String(withUiBody.code ?? "")}`,
      withoutUiStatus: 201,
      withoutUiPairUrl: null,
    });
  });
});

function createPairingPool() {
  const pool = makePool();

  pool.query.mockImplementation(async (rawSql: string) => {
    if (/^INSERT INTO lore\.pairings\b/i.test(String(rawSql).trim())) {
      return { rows: [{ expiresAt: FIXED_EXPIRES_AT }] };
    }

    return { rows: [] };
  });

  return pool;
}

function configureOAuthEnv(uiUrl?: string): void {
  process.env.GITHUB_APP_CLIENT_ID = "client-id";
  process.env.GITHUB_APP_CLIENT_SECRET = "client-secret";
  process.env.LORE_API_URL = "https://lore-api.example.com";
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;

  if (uiUrl) {
    process.env.LORE_UI_URL = uiUrl;

    return;
  }

  delete process.env.LORE_UI_URL;
}

function parsePayload(rawPayload: string): Record<string, unknown> {
  return JSON.parse(rawPayload) as Record<string, unknown>;
}
