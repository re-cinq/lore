import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { createServer, type Server } from "node:http";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

const SETTINGS = { utopia: { kb_id: "kb-1" } };
const TREE = ["src/x/b.ts", "src/a.test.ts", "README.md"];
const githubReads: string[] = [];

const fakeFiles = {
  defaultBranch: async () => "main",
  headSha: async (branch: string) => `${branch}-head`,
  tree: async (ref: string) => {
    githubReads.push(`tree ${ref}`);

    return TREE;
  },
  read: async (path: string) =>
    path === "src/x/b.ts"
      ? "export function advance(state: number) {\n  return state;\n}\n"
      : null,
};
let repoSettings: Record<string, unknown> = SETTINGS;

vi.mock("../../../../outbound/project-boot.js", () => ({
  projectFor: async () => ({
    repo: fakeFiles,
    settings: { rawSettings: async () => repoSettings },
  }),
}));

import { buildServer } from "../../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };
const pushed: string[] = [];
let server: Server;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";

    req.on("data", (chunk) => (body += String(chunk)));
    req.on("end", () => {
      pushed.push(
        `${req.url} ${(JSON.parse(body || "{}") as { external_id?: string }).external_id}`,
      );
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ action: "created" }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();

  enforceTrue(
    !(addr === null || typeof addr === "string"),
    Error,
    "no server address",
  );
  process.env.UTOPIA_API_URL = `http://127.0.0.1:${addr.port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

const REPORT_ROW = {
  id: "1",
  repo: "re-cinq/lore",
  commit: "report-sha",
  branch: "main",
  tests: [
    {
      id: "src/a.test.ts::counts rounds",
      name: "counts rounds",
      file: "src/a.test.ts",
      startLine: 4,
      anchorHash: "1e7912b3",
    },
  ],
  outcomes: { "src/a.test.ts::counts rounds": true },
  received_at: new Date("2026-11-20T10:00:00Z"),
};

const poolHolding = () => {
  const pool = makePool();

  pool.__client.query.mockImplementation((sql: string, params: string[]) =>
    /pg_(?:try_)?advisory_(?:un)?lock/.test(sql)
      ? Promise.resolve({ rows: [{ locked: true }] })
      : pool.query(sql, params),
  );
  pool.query.mockImplementation(async (sql: string, params: string[]) => {
    if (/FROM lore\.utopia_kind_sources/.test(sql)) {
      return {
        rows: [
          { id: `src-${params[1]}`, key: `utp_${params[1]}`, kbId: "kb-1" },
        ],
      };
    }

    if (/FROM pipeline\.test_reports/.test(sql)) {
      return { rows: /commit <>/.test(sql) ? [] : [REPORT_ROW] };
    }

    return {
      rows: /FROM lore\.repos/.test(sql) ? [{ full_name: "re-cinq/lore" }] : [],
    };
  });

  return pool;
};

const backfill = (pool: unknown) =>
  buildServer(() => pool as never).inject({
    method: "POST",
    url: "/api/repos/re-cinq/lore/utopia/backfill/coverage",
    headers: AUTH,
  });

describe("POST /api/repos/{owner}/{repo}/utopia/backfill/coverage", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    repoSettings = SETTINGS;
    pushed.length = 0;
    githubReads.length = 0;
  });
  afterEach(() => {
    process.env = {
      ...originalEnv,
      UTOPIA_API_URL: process.env.UTOPIA_API_URL,
    };
  });

  it("mirrors code:src/x/b.ts at main-head and the report's test of src/a.test.ts with its lines item to the test-coverage source", async () => {
    const res = await backfill(poolHolding());

    expect({ status: res.statusCode, body: res.result, pushed }).toEqual({
      status: 200,
      body: {
        commit: "main-head",
        report_commit: "report-sha",
        code: { files: 1, skipped: 0, created: 1, updated: 0, unchanged: 0 },
        tests: { files: 1, skipped: 0, created: 2, updated: 0, unchanged: 0 },
        failed: [],
      },
      pushed: [
        "/api/v1/sources/src-test-coverage/statements code:src/x/b.ts",
        "/api/v1/sources/src-test-coverage/statements test:src/a.test.ts#1e7912b3",
        "/api/v1/sources/src-test-coverage/statements test:src/a.test.ts#1e7912b3.lines",
      ],
    });
  });

  it("answers 409 utopia_not_set_up and reads nothing from GitHub when re-cinq/lore has no Utopia knowledge base and UTOPIA_TOKEN is unset", async () => {
    repoSettings = {};
    const res = await backfill(poolHolding());

    expect({
      status: res.statusCode,
      code: (res.result as { code?: string }).code,
      reads: githubReads,
    }).toEqual({ status: 409, code: "utopia_not_set_up", reads: [] });
  });

  it("answers 404 for a repo Lore does not hold", async () => {
    const res = await backfill(makePool());

    expect({ status: res.statusCode, reads: githubReads, pushed }).toEqual({
      status: 404,
      reads: [],
      pushed: [],
    });
  });

  it("answers 503 when UTOPIA_API_URL is unset", async () => {
    delete process.env.UTOPIA_API_URL;
    const res = await backfill(poolHolding());

    expect(res.statusCode).toBe(503);
  });
});
