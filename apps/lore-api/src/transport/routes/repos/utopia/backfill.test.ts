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
const TREE = ["specs/a/spec.md", "adrs/ADR-001-auth.md", "src/index.ts"];
const githubReads: string[] = [];

const fakeFiles = {
  defaultBranch: async () => "main",
  headSha: async (branch: string) => `${branch}-head`,
  tree: async (ref: string) => {
    githubReads.push(`tree ${ref}`);

    return TREE;
  },
  read: async (path: string, ref: string) =>
    path.endsWith(".md") ? `# ${path}\n\nRead at ${ref}.\n` : null,
  readStrict: async (path: string) =>
    TREE.includes(path) ? `# ${path}\n` : null,
  branchHistory: async () => [],
  trackerActivity: async () => [],
  tags: async () => [],
  releases: async () => [],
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
const pushes: string[] = [];
let server: Server;
let rejectDocumentPush = false;

beforeAll(async () => {
  server = createServer((req, res) => {
    pushes.push(`${req.method} ${req.url} ${req.headers.authorization}`);
    req.resume();

    if (rejectDocumentPush && req.url?.endsWith("/ingest")) {
      res.writeHead(400).end(JSON.stringify({ error: "document refused" }));

      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ action: "created" }));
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

const poolHolding = () => {
  const pool = makePool();

  pool.query.mockImplementation(async (sql: string, params: string[]) => {
    if (/FROM (memory\.|lore\.utopia_memory_sources)/.test(sql)) {
      return { rows: [] };
    }

    if (/FROM lore\.utopia_kind_sources/.test(sql)) {
      return {
        rows: [
          { id: `src-${params[1]}`, key: `utp_${params[1]}`, kbId: "kb-1" },
        ],
      };
    }

    if (/nextval/.test(sql)) {
      return { rows: [{ drawn: "1" }] };
    }

    return {
      rows: /FROM lore\.repos/.test(sql) ? [{ full_name: "re-cinq/lore" }] : [],
    };
  });

  return pool;
};

const HELD_FILE_ROWS: Record<string, string> = {
  "code:": "src/gone.ts",
  "test:": "src/gone.test.ts",
};

const heldFileRows = (sql: string, params: string[]) => {
  if (/AND starts_with\(p\.path, \$2\)/.test(sql)) {
    const path = HELD_FILE_ROWS[params[1]];

    return { rows: path ? [{ path }] : [] };
  }
  const held = /^(code|test):/.test(params[1] ?? "");

  return held && /SELECT external_ids FROM lore\.utopia_pushed_items/.test(sql)
    ? { rows: [{ external_ids: [`${params[1]}#1`] }] }
    : null;
};

const poolHoldingGoneFiles = (ledger: unknown[][]) => {
  const pool = poolHolding();
  const holding = pool.query.getMockImplementation()!;

  pool.query.mockImplementation(async (sql: string, params: string[]) => {
    if (/INSERT INTO lore\.utopia_pushed_items/.test(sql)) {
      ledger.push(sql.startsWith("WITH removed AS") ? [...params, []] : params);
    }

    return heldFileRows(sql, params ?? []) ?? holding(sql, params);
  });
  pool.__client.query.mockImplementation((sql: string, params: string[]) =>
    /pg_(?:try_)?advisory_(?:un)?lock/.test(sql)
      ? Promise.resolve({ rows: [{ locked: true }] })
      : pool.query(sql, params),
  );

  return pool;
};

const backfill = (pool: unknown) =>
  buildServer(() => pool as never).inject({
    method: "POST",
    url: "/api/repos/re-cinq/lore/utopia/backfill",
    headers: AUTH,
  });

const NOTHING_WALKED = {
  from: null,
  to: null,
  entries: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  failed: [],
};

describe("POST /api/repos/{owner}/{repo}/utopia/backfill", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    repoSettings = SETTINGS;
    pushes.length = 0;
    githubReads.length = 0;
  });
  afterEach(() => {
    process.env = {
      ...originalEnv,
      UTOPIA_API_URL: process.env.UTOPIA_API_URL,
    };
  });

  it("mirrors the spec and the ADR at main-head, each as a text document in the docs source and a statement in the test-coverage source, and answers 2 documents and 4 created items", async () => {
    const pool = poolHolding();
    const res = await backfill(pool);

    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining(
        "SET utopia_backfilled_at = GREATEST(utopia_backfilled_at, now())",
      ),
      ["re-cinq/lore"],
    );
    expect({
      status: res.statusCode,
      body: res.result,
      pushes: [...pushes].sort(),
    }).toEqual({
      status: 200,
      body: {
        commit: "main-head",
        documents: 2,
        created: 4,
        updated: 0,
        unchanged: 0,
        failed: [],
        commits: {
          branch: "main",
          from: null,
          to: null,
          commits: 0,
          created: 0,
          updated: 0,
          unchanged: 0,
          failed: [],
        },
        tracker: {
          from: null,
          to: null,
          entries: 0,
          created: 0,
          updated: 0,
          unchanged: 0,
          failed: [],
        },
        releases: {
          tags: 0,
          releases: 0,
          created: 0,
          updated: 0,
          unchanged: 0,
          failed: [],
        },
        memory: {
          memories: { ...NOTHING_WALKED, pass_complete: true },
          episodes: NOTHING_WALKED,
        },
      },
      pushes: [
        "POST /api/v1/sources/src-docs/ingest Bearer utp_docs",
        "POST /api/v1/sources/src-docs/ingest Bearer utp_docs",
        "POST /api/v1/sources/src-test-coverage/statements Bearer utp_test-coverage",
        "POST /api/v1/sources/src-test-coverage/statements Bearer utp_test-coverage",
      ],
    });
  });

  it("keeps the previous completion when any document fails to mirror", async () => {
    const pool = poolHolding();

    rejectDocumentPush = true;

    try {
      const res = await backfill(pool);

      expect(res.statusCode).toBe(200);
      expect((res.result as { failed: string[] }).failed).not.toHaveLength(0);
      expect(pool.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET utopia_backfilled_at"),
        expect.anything(),
      );
    } finally {
      rejectDocumentPush = false;
    }
  });

  it("tombstones code:src/gone.ts and test:src/gone.test.ts, which the ledger holds and main-head no longer has, in the test-coverage source and clears their ledger rows", async () => {
    process.env.UTOPIA_TOKEN = "utp_pat_lore";
    const ledger: unknown[][] = [];
    const res = await backfill(poolHoldingGoneFiles(ledger));

    expect({
      status: res.statusCode,
      failed: (res.result as { failed: string[] }).failed,
      cleared: ledger.filter(([, path]) => /^(code|test):/.test(String(path))),
    }).toEqual({
      status: 200,
      failed: [],
      cleared: [
        ["re-cinq/lore", "code:src/gone.ts", []],
        ["re-cinq/lore", "test:src/gone.test.ts", []],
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
      pushes,
    }).toEqual({
      status: 409,
      code: "utopia_not_set_up",
      reads: [],
      pushes: [],
    });
  });

  it("answers 404 for a repo Lore does not hold", async () => {
    const res = await backfill(makePool());

    expect(res.statusCode).toBe(404);
  });

  it("answers 503 when UTOPIA_API_URL is unset", async () => {
    delete process.env.UTOPIA_API_URL;
    const res = await backfill(poolHolding());

    expect(res.statusCode).toBe(503);
  });
});
