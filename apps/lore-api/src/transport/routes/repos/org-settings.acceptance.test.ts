import { createHash } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const fakeSettings = { record: vi.fn(), rawSettings: vi.fn() };

vi.mock("../../../outbound/project-boot.js", () => ({
  projectFor: vi.fn(async () => ({ settings: fakeSettings })),
}));

import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };
const FIXED_NOW = new Date("2026-11-17T00:00:00.000Z");

const ORG_SESSIONS = [
  {
    token: "session-acme-ada",
    login: "ada",
    githubId: 101,
    repo: "acme-corp/app",
  },
  {
    token: "session-recinq-bob",
    login: "bob",
    githubId: 202,
    repo: "re-cinq/lore",
  },
] as const;

function settingsSessionPool(
  settingsRows: Array<{ key: string; value: string; updated_at: string }>,
  repoCount: number,
) {
  const pool = makePool();

  pool.query.mockImplementation(async (sql: unknown, params: unknown[] = []) =>
    answerSettingsQuery(String(sql), params, settingsRows, repoCount),
  );

  return pool;
}

function answerSettingsQuery(
  sql: string,
  params: unknown[],
  settingsRows: Array<{ key: string; value: string; updated_at: string }>,
  repoCount: number,
) {
  if (sql.includes("api_tokens SET last_used")) {
    return sessionLookupResult(String(params[0]));
  }

  if (sql.includes("FROM lore.github_installations")) {
    return {
      rows: [
        {
          installation_id: "7001",
          account_login: "acme-corp",
          suspended_at: null,
        },
        {
          installation_id: "7002",
          account_login: "re-cinq",
          suspended_at: null,
        },
      ],
    };
  }

  if (sql.includes("FROM lore.settings")) {
    return { rows: settingsRows };
  }

  if (sql.includes("FROM lore.repos")) {
    return { rows: [{ count: repoCount }] };
  }

  return { rows: [] };
}

function sessionLookupResult(tokenHash: string) {
  const member = ORG_SESSIONS.find(
    (entry) =>
      createHash("sha256").update(entry.token).digest("hex") === tokenHash,
  );

  if (!member) {
    return { rows: [] };
  }

  return {
    rows: [
      {
        id: `session-${member.login}`,
        scopes: ["admin"],
        kind: "user",
        login: member.login,
        displayName: member.login,
        avatarUrl: null,
        repos: [member.repo],
        github_repo_ids: [],
        github_id: member.githubId,
        githubRepoId: null,
        membership_checked_at: FIXED_NOW,
        reposRefreshedAt: FIXED_NOW,
        encryptedTokens: null,
        startedAt: FIXED_NOW,
        expiresAt: null,
      },
    ],
  };
}

describe("org settings + pack.sync", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("fetches the pack.sync key correctly parsed when present", async () => {
    const pool = makePool();
    const mockJson = {
      repo: "acme/lore-pack",
      ref: "main",
      commit: "a1b2c3d",
      applied_at: new Date("2026-11-17T00:00:00.000Z").toISOString(),
      agent_count: 5,
      line_count: 120,
      extra_count: 2,
      refused_files: [{ path: "bad.txt", reason: "invalid" }],
      agents: ["acme-triage"],
      pipelines: ["acme-release"],
      error: null,
      error_at: null,
    };

    pool.query
      .mockResolvedValueOnce({
        rows: [
          {
            key: "pack.sync",
            value: JSON.stringify(mockJson),
            updated_at: "2026-11-17T00:00:00.000Z",
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ count: 1 }] });

    const server = buildServer(() => pool as never);
    const res = await server.inject({
      method: "GET",
      url: "/api/settings",
      headers: AUTH,
    });

    expect(res.statusCode).toBe(200);
    const result = res.result as {
      settings: { key: string; value: string }[];
      pack_sync: unknown;
    };
    const packSync = result.settings.find((s) => s.key === "pack.sync");

    expect(packSync?.value).toBe(JSON.stringify(mockJson));
    expect(result.pack_sync).toEqual({
      ...mockJson,
      skill_count: 0,
      skills: [],
      agent_files: [],
    });
  });

  it("returns identical org settings, repo_count across connected organizations, and pack_sync to sessions of two different connected organizations", async () => {
    vi.setSystemTime(FIXED_NOW);
    process.env.GITHUB_ORG = "re-cinq";
    process.env.GITHUB_ORGS = "re-cinq,acme-corp";
    const packSyncJson = {
      repo: "re-cinq/lore-pack",
      ref: "main",
      commit: "a1b2c3d",
      applied_at: "2026-11-17T00:00:00.000Z",
      agent_count: 2,
      line_count: 40,
      extra_count: 0,
      refused_files: [],
      agents: ["loop-tdd"],
      pipelines: ["implementation-loop"],
      error: null,
      error_at: null,
    };
    const storedSettings = [
      {
        key: "api_url",
        value: "https://lore.example",
        updated_at: "2026-11-17T00:00:00.000Z",
      },
      {
        key: "pack.sync",
        value: JSON.stringify(packSyncJson),
        updated_at: "2026-11-17T00:00:00.000Z",
      },
    ];
    const pool = settingsSessionPool(storedSettings, 2);
    const server = buildServer(() => pool as never);
    const acmeRes = await server.inject({
      method: "GET",
      url: "/api/settings",
      headers: { authorization: "Bearer session-acme-ada" },
    });
    const recinqRes = await server.inject({
      method: "GET",
      url: "/api/settings",
      headers: { authorization: "Bearer session-recinq-bob" },
    });

    expect({
      statuses: [acmeRes.statusCode, recinqRes.statusCode],
      acme: acmeRes.result,
      recinq: recinqRes.result,
    }).toEqual({
      statuses: [200, 200],
      acme: {
        settings: storedSettings,
        repo_count: 2,
        pack_sync: {
          ...packSyncJson,
          skill_count: 0,
          skills: [],
          agent_files: [],
        },
      },
      recinq: {
        settings: storedSettings,
        repo_count: 2,
        pack_sync: {
          ...packSyncJson,
          skill_count: 0,
          skills: [],
          agent_files: [],
        },
      },
    });
  });
});
