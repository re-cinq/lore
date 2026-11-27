import type { HTTP_METHODS, ServerInjectOptions } from "@hapi/hapi";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { useMirrorOwner } from "@re-cinq/lore-shared/floor/floor-client.js";
import {
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../../app/build-server.js";

interface RecordedUse {
  id: number;
  used_at: Date;
  caller: string | null;
  github_repo_id: number | null;
}

interface RepoFixture {
  id: string;
  owner: string;
  name: string;
  full_name: string;
  github_id: string | null;
  owner_id: string | null;
  default_branch: string;
  team: string;
  settings: Record<string, unknown>;
  last_ingested_at: string | null;
}

const FIXED_NOW = new Date("2026-11-26T10:00:00.000Z");
const WINDOW_START = new Date("2026-11-01T00:00:00.000Z");
const ORIGINAL_ENV = { ...process.env };

describe("Shared-token use records target repository GitHub numeric id (FR-326)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: FIXED_NOW, toFake: ["Date"] });
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.LORE_CACHE_ENABLED = "false";
    delete process.env.LORE_DGRAPH_HTTP;
    delete process.env.LORE_UTOPIA_URL;
    useMirrorOwner(async () => null);
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...ORIGINAL_ENV };
    setPool(null as never);
    useMirrorOwner(null);
  });

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-326",
  })(
    "records the repository GitHub numeric id for path, query, and payload requests and leaves null when no repository or id applies",
    async () => {
      const { server, recordedUses } = createRepoTrackingServer([
        {
          id: "repo-101",
          owner: "acme",
          name: "app",
          full_name: "acme/app",
          github_id: "101",
          owner_id: "42",
          default_branch: "main",
          team: "org_shared",
          settings: {},
          last_ingested_at: null,
        },
      ]);

      const send = sharedTokenSender(server);
      const pathReply = await send(
        "GET",
        "/api/repos/acme/app/ingest-state?kind=specs",
        "lore-code-trace/1.0",
      );
      const queryReply = await send(
        "GET",
        "/api/repo-status?repo=acme/app",
        "lore-statusline/1.0",
      );
      const payloadReply = await send(
        "POST",
        "/api/ingest",
        "lore-ci-workflow/1.0",
        { repo: "acme/app", files: [] },
      );
      const readinessReply = await send(
        "GET",
        "/api/shared-token/readiness",
        "lore-cli/1.0",
      );
      const unknownRepoReply = await send(
        "GET",
        "/api/repo-status?repo=acme/unknown",
        "lore-cli/1.0",
      );

      expect({
        statuses: [
          pathReply.statusCode,
          queryReply.statusCode,
          payloadReply.statusCode,
          readinessReply.statusCode,
          unknownRepoReply.statusCode,
        ],
        recorded: recordedUses.map((use) => ({
          caller: use.caller,
          github_repo_id: use.github_repo_id,
        })),
      }).toEqual({
        statuses: [200, 200, 200, 200, 200],
        recorded: [
          { caller: "lore-code-trace/1.0", github_repo_id: 101 },
          { caller: "lore-statusline/1.0", github_repo_id: 101 },
          { caller: "lore-ci-workflow/1.0", github_repo_id: 101 },
          { caller: "lore-cli/1.0", github_repo_id: null },
          { caller: "lore-cli/1.0", github_repo_id: null },
        ],
      });
    },
  );
});

function sharedTokenSender(server: ReturnType<typeof buildServer>) {
  return (
    method: HTTP_METHODS,
    url: string,
    userAgent: string,
    payload?: ServerInjectOptions["payload"],
  ) =>
    server.inject({
      method,
      url,
      headers: {
        authorization: `Bearer ${LEGACY_TOKEN}`,
        "user-agent": userAgent,
      },
      ...(payload !== undefined ? { payload } : {}),
    });
}

function createRepoTrackingServer(repos: RepoFixture[]) {
  const recordedUses: RecordedUse[] = [];
  const pool = makePool();
  const state = { repos, recordedUses, nextId: 1 };

  pool.query.mockImplementation((rawSql: unknown, params: unknown[] = []) =>
    Promise.resolve(routeSql(state, String(rawSql), params)),
  );
  pool.__client.query.mockImplementation(
    (rawSql: unknown, params: unknown[] = []) =>
      Promise.resolve(routeSql(state, String(rawSql), params)),
  );
  setPool(pool as never);

  return { server: buildServer(() => pool as never), recordedUses };
}

function routeSql(
  state: { repos: RepoFixture[]; recordedUses: RecordedUse[]; nextId: number },
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount?: number } {
  if (/insert\s+into\s+lore\.shared_token_uses\b/i.test(sql)) {
    return handleInsertUse(state, sql, params);
  }

  if (/update\s+lore\.shared_token_uses\b/i.test(sql)) {
    return handleUpdateUse(state.recordedUses, sql, params);
  }

  if (/from\s+lore\.shared_token_window\b/i.test(sql)) {
    return {
      rows: [
        {
          started_at: WINDOW_START,
          heartbeat_at: FIXED_NOW,
          last_use_at: latestUseAt(state.recordedUses),
        },
      ],
    };
  }

  if (/lore\.repos\b/i.test(sql)) {
    return handleReposQuery(state.repos, sql, params);
  }

  if (/count\(\*\)/i.test(sql)) {
    return { rows: [{ c: 0 }] };
  }

  return { rows: [] };
}

function handleInsertUse(
  state: { recordedUses: RecordedUse[]; nextId: number },
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  const id = state.nextId++;
  const entry = extractInsertedUse(id, sql, params);

  state.recordedUses.push(entry);

  return { rows: [{ id }], rowCount: 1 };
}

function handleUpdateUse(
  recordedUses: RecordedUse[],
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  const repoIdMatch = /github_repo_id\s*=\s*\$(\d+)/i.exec(sql);
  const idMatch = /\bid\s*=\s*\$(\d+)/i.exec(sql);
  const repoIdRaw = repoIdMatch ? params[Number(repoIdMatch[1]) - 1] : null;
  const targetId = idMatch
    ? Number(params[Number(idMatch[1]) - 1])
    : recordedUses.at(-1)?.id;
  const target = recordedUses.find((entry) => entry.id === targetId);

  if (!target) {
    return { rows: [], rowCount: 0 };
  }

  target.github_repo_id = normalizeRepoId(repoIdRaw);

  return { rows: [{ id: target.id }], rowCount: 1 };
}

function handleReposQuery(
  repos: RepoFixture[],
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  const matched = matchRepos(repos, params);

  if (sql.includes("id_count")) {
    return {
      rows: matched.map((repo) => ({
        github_id: repo.github_id,
        id_count: repos.filter((other) => other.github_id === repo.github_id)
          .length,
      })),
    };
  }

  if (sql.includes("AS onboarded")) {
    return { rows: matched.map(() => ({ onboarded: 1 })) };
  }

  return {
    rows: matched.map((repo) => ({
      ...repo,
      fullName: repo.full_name,
      githubId: repo.github_id,
      ownerId: repo.owner_id,
      defaultBranch: repo.default_branch,
    })),
  };
}

function matchRepos(repos: RepoFixture[], params: unknown[]): RepoFixture[] {
  const needles = params
    .filter((param) => param !== null && param !== undefined)
    .map((param) => String(param).toLowerCase());

  if (needles.length === 0) {
    return repos;
  }

  return repos.filter((repo) =>
    [repo.full_name, repo.github_id ?? "", repo.id].some((field) =>
      needles.includes(field.toLowerCase()),
    ),
  );
}

function extractInsertedUse(
  id: number,
  sql: string,
  params: unknown[],
): RecordedUse {
  const colsMatch =
    /insert\s+into\s+lore\.shared_token_uses\s*\(([^)]+)\)\s*values\s*\(([^)]+)\)/i.exec(
      sql,
    );

  enforceTrue(colsMatch !== null, Error, `unexpected insert sql: ${sql}`);
  const columns = colsMatch[1]
    .split(",")
    .map((col) => col.trim().toLowerCase());
  const values = colsMatch[2].split(",").map((expr) => expr.trim());
  const rawUsedAt = columnValue("used_at", columns, values, params);
  const rawCaller = columnValue("caller", columns, values, params);
  const rawRepoId = columnValue("github_repo_id", columns, values, params);

  return {
    id,
    used_at: rawUsedAt instanceof Date ? rawUsedAt : FIXED_NOW,
    caller: typeof rawCaller === "string" ? rawCaller : null,
    github_repo_id: normalizeRepoId(rawRepoId),
  };
}

function columnValue(
  column: string,
  columns: string[],
  values: string[],
  params: unknown[],
): unknown {
  const idx = columns.indexOf(column);

  if (idx === -1) {
    return undefined;
  }

  const expr = values[idx] ?? "";
  const paramMatch = /^\$(\d+)$/.exec(expr);

  if (paramMatch) {
    return params[Number(paramMatch[1]) - 1];
  }

  return /^null$/i.test(expr) ? null : undefined;
}

function normalizeRepoId(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }

  if (typeof raw === "string" && /^\d+$/.test(raw)) {
    return Number(raw);
  }

  return null;
}

function latestUseAt(uses: RecordedUse[]): Date | null {
  if (uses.length === 0) {
    return null;
  }

  return uses.reduce(
    (latest, use) => (use.used_at > latest ? use.used_at : latest),
    uses[0].used_at,
  );
}
