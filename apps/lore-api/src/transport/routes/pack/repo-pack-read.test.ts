import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { repoPackReadRoute } from "./repo-pack-read.js";
import type { RepoPackView } from "../../../work/pack/read-repo-pack.js";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };
const POOL = {} as Pool;
const VIEW: RepoPackView = {
  sync: {
    commit: "9a7b72d",
    commit_url: "https://github.com/acme/widgets/commit/9a7b72d",
    applied_at: "2026-12-08T09:30:00.000Z",
    agents: [
      {
        name: "reviewer",
        source: "override",
        path: ".lore/agents/reviewer.md",
      },
    ],
    skills: [],
    lines: [],
    refused_files: [],
    error: null,
    error_at: null,
  },
  agents: [
    {
      name: "reviewer",
      sources: { model: { layer: "lore", file: null } },
    },
  ],
};

function recordingRead(view: RepoPackView) {
  const asked: string[] = [];
  const read = async (_pool: Pool, repo: string) => {
    asked.push(repo);

    return view;
  };

  return { asked, read };
}

async function get(
  read: (pool: Pool, repo: string) => Promise<RepoPackView>,
  options: {
    pool?: Pool | null;
    headers?: Record<string, string>;
    tokens?: ReturnType<typeof makePool>;
  } = {},
) {
  const server = Hapi.server();

  registerBearerScope(server, () => (options.tokens ?? makePool()) as never);
  server.route(
    repoPackReadRoute(
      () => (options.pool === undefined ? POOL : options.pool),
      read,
    ),
  );
  const res = await server.inject({
    method: "GET",
    url: "/api/repos/acme/widgets/pack",
    headers: options.headers ?? AUTH,
  });

  return { status: res.statusCode, body: JSON.parse(res.payload) };
}

describe("GET /api/repos/{owner}/{repo}/pack", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("answers the view of acme/widgets to a read-scoped token and reads it once", async () => {
    const tokens = makePool();
    const { asked, read } = recordingRead(VIEW);

    tokens.query.mockResolvedValue({ rows: [{ scopes: ["read"] }] });
    const answer = await get(read, {
      tokens,
      headers: { authorization: "Bearer db-read" },
    });

    expect({ answer, asked }).toEqual({
      answer: { status: 200, body: VIEW },
      asked: ["acme/widgets"],
    });
  });

  it("answers 401 without a token and reads nothing", async () => {
    const { asked, read } = recordingRead(VIEW);
    const answer = await get(read, { headers: {} });

    expect({ status: answer.status, asked }).toEqual({
      status: 401,
      asked: [],
    });
  });

  it("answers 503 when the database is not configured and reads nothing", async () => {
    const { asked, read } = recordingRead(VIEW);
    const answer = await get(read, { pool: null });

    expect({ status: answer.status, asked }).toEqual({
      status: 503,
      asked: [],
    });
  });
});
