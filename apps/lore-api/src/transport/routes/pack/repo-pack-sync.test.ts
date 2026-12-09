import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { repoPackSyncRoute, type RepoPackSyncRun } from "./repo-pack-sync.js";
import type { LeasedRepoPackSync } from "../../../work/pack/sync-repo-pack.js";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };
const POOL = {} as Pool;
const APPLIED: LeasedRepoPackSync = {
  status: "applied",
  commit: "9a7b72d",
  changed: ["variant/reviewer"],
  refused: [],
};

function recordingSync(result: LeasedRepoPackSync) {
  const asked: string[] = [];
  const sync: RepoPackSyncRun = async (_pool, repo) => {
    asked.push(repo);

    return result;
  };

  return { asked, sync };
}

async function post(
  sync: RepoPackSyncRun,
  options: {
    pool?: Pool | null;
    headers?: Record<string, string>;
    tokens?: ReturnType<typeof makePool>;
  } = {},
) {
  const server = Hapi.server();

  registerBearerScope(server, () => (options.tokens ?? makePool()) as never);
  server.route(
    repoPackSyncRoute(
      () => (options.pool === undefined ? POOL : options.pool),
      sync,
    ),
  );
  const res = await server.inject({
    method: "POST",
    url: "/api/repos/acme/widgets/pack/sync",
    headers: options.headers ?? AUTH,
  });

  return { status: res.statusCode, body: JSON.parse(res.payload) };
}

describe("POST /api/repos/{owner}/{repo}/pack/sync", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("syncs acme/widgets and answers the applied result", async () => {
    const { asked, sync } = recordingSync(APPLIED);

    expect({ answer: await post(sync), asked }).toEqual({
      answer: { status: 200, body: APPLIED },
      asked: ["acme/widgets"],
    });
  });

  it("answers an unchanged result as it is", async () => {
    const unchanged = { status: "unchanged" as const, commit: "9a7b72d" };

    expect(await post(recordingSync(unchanged).sync)).toEqual({
      status: 200,
      body: unchanged,
    });
  });

  it("answers 200 with the failure when the sync failed", async () => {
    const failed = { status: "failed" as const, error: "HTTP 502" };

    expect(await post(recordingSync(failed).sync)).toEqual({
      status: 200,
      body: failed,
    });
  });

  it("answers the skipped lease as it is when the lease is held", async () => {
    const held = { skipped: "lease held" as const };

    expect(await post(recordingSync(held).sync)).toEqual({
      status: 200,
      body: held,
    });
  });

  it("answers the refused file with its reason in an applied sync", async () => {
    const refusing: LeasedRepoPackSync = {
      ...APPLIED,
      refused: [
        { path: ".lore/agents/reviewer.md", reason: "unknown key modle" },
      ],
    };

    expect(await post(recordingSync(refusing).sync)).toEqual({
      status: 200,
      body: refusing,
    });
  });

  it("refuses a read-scoped token with 403 and syncs nothing", async () => {
    const tokens = makePool();
    const { asked, sync } = recordingSync(APPLIED);

    tokens.query.mockResolvedValue({ rows: [{ scopes: ["read"] }] });
    const answer = await post(sync, {
      tokens,
      headers: { authorization: "Bearer db-read" },
    });

    expect({ status: answer.status, asked }).toEqual({
      status: 403,
      asked: [],
    });
  });

  it("answers 401 without a token and syncs nothing", async () => {
    const { asked, sync } = recordingSync(APPLIED);
    const answer = await post(sync, { headers: {} });

    expect({ status: answer.status, asked }).toEqual({
      status: 401,
      asked: [],
    });
  });

  it("answers 503 when the database is not configured and syncs nothing", async () => {
    const { asked, sync } = recordingSync(APPLIED);
    const answer = await post(sync, { pool: null });

    expect({ status: answer.status, asked }).toEqual({
      status: 503,
      asked: [],
    });
  });
});
