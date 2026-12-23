import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LEGACY_TOKEN,
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";
import { ScorecardSchema } from "../../../work/analytics/scorecard-model.js";

const ORIGINAL_ENV = { ...process.env };
const READ_SERVICE_TOKEN = "scorecard-unmeasured-read-token";

interface TileExpectation {
  key: string;
  namePattern: RegExp;
  reasonPatterns: RegExp[];
}

const EXPECTED_TILES: TileExpectation[] = [
  {
    key: "plan_gate",
    namePattern: /\bplan\b.*\bgate\b/,
    reasonPatterns: [/plan.*approved.*first time|not record.*plan/i],
  },
  {
    key: "spec_gate",
    namePattern: /\bspec\b.*\bgate\b/,
    reasonPatterns: [/spec writer.*person|stopped for a person/i],
  },
  {
    key: "security_gate",
    namePattern: /\bsecurity\b.*\bgate\b/,
    reasonPatterns: [/security scanner/i, /first[- ]push|not recorded/i],
  },
  {
    key: "straight_through",
    namePattern: /\bstraight\b.*\bthrough\b/,
    reasonPatterns: [/all four gates/i],
  },
  {
    key: "pr_closed_unmerged",
    namePattern: /(pull request|pr) closed unmerged/,
    reasonPatterns: [/totals/i, /no list/i],
  },
  {
    key: "human_commit_loop_branch",
    namePattern: /human commit.*loop branch/,
    reasonPatterns: [/totals/i, /no list/i],
  },
  {
    key: "parked_ticket_answered",
    namePattern: /parked ticket answered/,
    reasonPatterns: [/totals/i, /no list/i],
  },
  {
    key: "ticket_edited_after_queued",
    namePattern: /ticket edited after.*queued/,
    reasonPatterns: [/totals/i, /no list/i],
  },
  {
    key: "context_eval",
    namePattern: /\bcontext\b.*\beval\b/,
    reasonPatterns: [/per document/i, /time window/i],
  },
  {
    key: "idea_to_ticket_queued",
    namePattern: /idea to (ticket )?queued/,
    reasonPatterns: [/does not measure (them|it) yet/i],
  },
  {
    key: "merge_to_deploy",
    namePattern: /merge to deploy/,
    reasonPatterns: [/does not measure (them|it) yet/i],
  },
];

describe("PDLC Scorecard not_measured tiles (T004)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    delete process.env.GITHUB_ORGS;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.clearAllMocks();
  });

  it.extend({
    spec: [
      "specs/pdlc-scorecard/spec.md#FR-010",
      "specs/pdlc-scorecard/spec.md#FR-011",
      "specs/pdlc-scorecard/spec.md#FR-015",
      "specs/pdlc-scorecard/spec.md#FR-018",
      "specs/pdlc-scorecard/spec.md#FR-014",
      "specs/pdlc-scorecard/spec.md#FR-036",
    ],
  })(
    "returns all listed gates and tiles with status not_measured, FR-015 plain-words reasons, and no item count when there are no records",
    async () => {
      const server = buildServer(
        () => createScorecardPool({ total: "0", merged: "0" }) as never,
      );
      const reply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: { authorization: `Bearer ${READ_SERVICE_TOKEN}` },
      });
      const parsed = ScorecardSchema.safeParse(reply.result);
      const tiles = parsed.success ? parsed.data.tiles : [];

      expect({
        status: reply.statusCode,
        schemaValid: parsed.success,
        tileChecks: evaluateTiles(tiles),
      }).toEqual({
        status: 200,
        schemaValid: true,
        tileChecks: expectedAllPass(),
      });
    },
  );

  it.extend({
    spec: ["specs/pdlc-scorecard/spec.md#FR-011"],
  })(
    "does not guess counts or values for listed tiles when pipeline tasks exist without per-item gate records",
    async () => {
      const server = buildServer(
        () => createScorecardPool({ total: "10", merged: "7" }) as never,
      );
      const reply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: { authorization: `Bearer ${READ_SERVICE_TOKEN}` },
      });
      const parsed = ScorecardSchema.safeParse(reply.result);
      const tiles = parsed.success ? parsed.data.tiles : [];

      expect({
        status: reply.statusCode,
        schemaValid: parsed.success,
        tileChecks: evaluateTiles(tiles),
      }).toEqual({
        status: 200,
        schemaValid: true,
        tileChecks: expectedAllPass(),
      });
    },
  );
});

function expectedAllPass(): Record<string, string> {
  const entries = EXPECTED_TILES.map((spec) => [spec.key, "ok"]);

  return Object.fromEntries(entries);
}

function evaluateTiles(rawTiles: unknown[]): Record<string, string> {
  const tiles = rawTiles.filter(isRecord);
  const entries = EXPECTED_TILES.map((spec) => [
    spec.key,
    checkOneTile(spec, tiles),
  ]);

  return Object.fromEntries(entries);
}

function checkOneTile(
  spec: TileExpectation,
  tiles: Record<string, unknown>[],
): string {
  const matches = tiles.filter((tile) =>
    spec.namePattern.test(tileTextOf(tile)),
  );

  if (matches.length !== 1) {
    return `expected 1 matching tile, found ${matches.length}`;
  }

  return validateTileFields(spec, matches[0]);
}

function validateTileFields(
  spec: TileExpectation,
  tile: Record<string, unknown>,
): string {
  if (tile.status !== "not_measured") {
    return `expected status not_measured, got ${String(tile.status)}`;
  }

  if (hasNumericCount(tile)) {
    return "expected no numeric value or item count";
  }

  return validateReason(spec, tile.reason);
}

function validateReason(spec: TileExpectation, reason: unknown): string {
  if (typeof reason !== "string" || reason.trim().length === 0) {
    return "missing plain-words reason";
  }

  const allMatched = spec.reasonPatterns.every((pattern) =>
    pattern.test(reason),
  );

  return allMatched ? "ok" : `unexpected reason wording: ${reason}`;
}

function hasNumericCount(tile: Record<string, unknown>): boolean {
  const countKeys = ["value", "count", "item_count", "itemCount"];

  return countKeys.some((key) => typeof tile[key] === "number");
}

function tileTextOf(tile: Record<string, unknown>): string {
  const fields = [tile.id, tile.label, tile.title, tile.name];

  return fields
    .filter((entry): entry is string => typeof entry === "string")
    .map(normalizeLabel)
    .join(" ");
}

function normalizeLabel(value: string): string {
  return value.toLowerCase().replaceAll(/[-_]+/g, " ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function createScorecardPool(counts: { total: string; merged: string }) {
  const pool = makePool();

  pool.query.mockImplementation(
    async (sql: string, params?: unknown[] | undefined) => {
      if (sql.includes("UPDATE pipeline.api_tokens")) {
        return { rows: tokenRows(params) };
      }

      if (
        sql.includes("FROM pipeline.tasks") &&
        sql.toLowerCase().includes("count(")
      ) {
        return { rows: [counts] };
      }

      return { rows: [] };
    },
  );

  return pool;
}

function tokenRows(params: unknown[] | undefined): unknown[] {
  const expectedHash = createHash("sha256")
    .update(READ_SERVICE_TOKEN)
    .digest("hex");

  if (String(params?.[0]) !== expectedHash) {
    return [];
  }

  return [
    {
      scopes: ["read"],
      kind: "service",
      login: null,
      displayName: null,
      avatarUrl: null,
      repos: [],
      startedAt: null,
      expiresAt: null,
    },
  ];
}
