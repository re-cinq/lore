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
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const pool = makePool();
const sourceReads: string[] = [];
const ingestState = new Map<string, string>();

const publishAnswer = (params: unknown[]) => {
  const [, pending, mirrored, report, cleared, commit] = params as [
    string,
    string,
    string,
    string,
    string[],
    string,
  ];

  if (ingestState.get(pending) === report) {
    ingestState.set(mirrored, commit);
    cleared
      .filter((kind) => ingestState.get(kind) === report)
      .forEach((kind) => ingestState.delete(kind));
  }

  return [];
};

const clearKinds = (kind: string | string[], commit: string) => {
  const kinds = typeof kind === "string" ? [kind] : kind;
  const keeps = (each: string) =>
    typeof kind === "string" && ingestState.get(each) === commit;

  kinds
    .filter((each) => !keeps(each))
    .forEach((each) => ingestState.delete(each));
};

const ingestStateAnswer = (sql: string, params: unknown[]) => {
  const [, kind, commit] = params as [string, string | string[], string];

  if (/^WITH held/.test(sql)) {
    return publishAnswer(params);
  }

  if (/^\s*SELECT/.test(sql)) {
    const held = ingestState.get(kind as string);

    return held ? [{ commit_sha: held }] : [];
  }

  if (/^\s*INSERT/.test(sql)) {
    ingestState.set(kind as string, commit);

    return [];
  }
  clearKinds(kind, commit);

  return [];
};

const RUNNER_SOURCE = [
  "export class Runner {",
  "  step(state: number) { return state + 1; }",
  "}",
].join("\n");

const SOURCES: Record<string, string> = {
  "src/runner.ts": RUNNER_SOURCE,
  "specs/count/spec.md": "- FR1 — Counts start.\n- FR2 — Counts end.\n",
};

vi.mock("@re-cinq/lore-server-core/platform/db.js", () => ({
  getPool: () => pool,
}));

const graph: { client: object | null; readFor: string[] } = {
  client: null,
  readFor: [],
};

vi.mock("@re-cinq/lore-shared", async (original) => ({
  ...(await original<object>()),
  createDgraphClient: () => graph.client,
  codeDefinitionsOf: async (_client: object, repo: string) => {
    graph.readFor.push(repo);

    return new Map();
  },
}));
vi.mock("../../../outbound/project-boot.js", () => ({
  projectFor: async () => ({
    repo: {
      read: async (path: string, ref: string) => {
        sourceReads.push(`${path}@${ref}`);

        return SOURCES[path] ?? null;
      },
      readStrict: async (path: string, ref: string) => {
        sourceReads.push(`${path}@${ref}`);
        enforceTrue(
          path !== "specs/busy/spec.md",
          Error,
          "GitHub answered 503",
        );

        return SOURCES[path] ?? null;
      },
    },
    settings: {
      rawSettings: async () => ({
        utopia: {
          kb_id: "kb-1",
          ontology_version: 13,
          sources_extract_off: true,
          history_sources_split: true,
        },
      }),
    },
  }),
}));

import { coverageLedger } from "../../../outbound/utopia/coverage-baseline.js";
import { LeaseLost } from "./part-lease.js";
import { coverageWriteLedger } from "./coverage-write-ledger.js";
import {
  mirrorReportFor,
  tombstoneOwedTestFiles,
  unmirrorTestFilesFor,
} from "./mirror-coverage.js";
import { mirrorCodeFor, unmirrorCodeFor } from "./mirror-code-delta.js";

const seen: string[] = [];
const bodies: Record<string, unknown>[] = [];
let server: Server;
let answer: Record<string, unknown>;
let heldCoverageSource: boolean;
let cleanupStatus: number;
let busyTestItemPushesLeft: number;
let busyStatus: number;
let droppedTestItemPushesLeft: number;
let refusedTestItemStatus: number | null;
let failedCleanupsLeft: number;
const pushedItems = new Map<string, string[]>();

const testItemPush = (body: Record<string, unknown>): boolean => {
  const id = String(body.external_id ?? "");

  return id !== "" && !id.endsWith(".lines");
};

const pushStatusOf = (body: Record<string, unknown>): number => {
  if (refusedTestItemStatus !== null && testItemPush(body)) {
    return refusedTestItemStatus;
  }

  if (busyTestItemPushesLeft > 0 && testItemPush(body)) {
    busyTestItemPushesLeft -= 1;

    return busyStatus;
  }

  return 200;
};

const droppedPush = (body: Record<string, unknown>): boolean => {
  if (droppedTestItemPushesLeft > 0 && testItemPush(body)) {
    droppedTestItemPushesLeft -= 1;

    return true;
  }

  return false;
};

const cleanupStatusNow = (): number => {
  if (failedCleanupsLeft > 0) {
    failedCleanupsLeft -= 1;

    return 503;
  }

  return cleanupStatus;
};

const pushedItemsAnswer = (sql: string, params: unknown[]) => {
  const [, path, ids] = params as [string, string, string[]];

  if (/^\s*INSERT/.test(sql)) {
    pushedItems.set(path, ids);

    return [];
  }
  const held = pushedItems.get(path);

  return held ? [{ external_ids: held }] : [];
};

const storedRows = (sql: string, params: unknown[]) => {
  if (/pipeline\.ingest_state/.test(sql)) {
    return ingestStateAnswer(sql, params);
  }

  return /lore\.utopia_pushed_items/.test(sql) && pushedItems.size > 0
    ? pushedItemsAnswer(sql, params)
    : null;
};

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = "";

    req.on("data", (chunk) => (body += String(chunk)));
    req.on("end", () => resolve(body));
  });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = JSON.parse((await readBody(req)) || "{}") as Record<
      string,
      unknown
    >;

    seen.push(`${req.method} ${req.url} ${req.headers.authorization}`);
    bodies.push(body);

    if (droppedPush(body)) {
      req.socket.destroy();

      return;
    }
    answerRequest(req, res, body);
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

function answerRequest(
  req: IncomingMessage,
  res: ServerResponse,
  body: Record<string, unknown>,
): void {
  res.setHeader("content-type", "application/json");
  res.statusCode = req.url?.endsWith("/missing/cleanup")
    ? cleanupStatusNow()
    : pushStatusOf(body);
  res.end(
    JSON.stringify(
      req.url?.endsWith("/sources")
        ? { ingest_token: "utp_new", source: { id: "src-new" } }
        : answer,
    ),
  );
}

afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  seen.length = 0;
  bodies.length = 0;
  sourceReads.length = 0;
  answer = { action: "created" };
  heldCoverageSource = true;
  cleanupStatus = 200;
  busyTestItemPushesLeft = 0;
  busyStatus = 503;
  droppedTestItemPushesLeft = 0;
  refusedTestItemStatus = null;
  failedCleanupsLeft = 0;
  pushedItems.clear();
  pool.__client.query.mockImplementation((sql: string, params: unknown[]) =>
    /pg_(?:try_)?advisory_(?:un)?lock/.test(sql)
      ? Promise.resolve({ rows: [{ locked: true }] })
      : pool.query(sql, params),
  );
  pool.query.mockClear();
  vi.stubEnv("UTOPIA_TOKEN", "utp_pat_lore");
  vi.stubEnv("LORE_UTOPIA_COVERAGE_INDEX", "true");
  vi.stubEnv("UTOPIA_WORKSPACE_ID", "ws-lore");
  ingestState.clear();
  pool.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    const stored = storedRows(sql, params);

    if (stored) {
      return { rows: stored };
    }

    if (/FROM lore\.utopia_kind_sources/.test(sql)) {
      return {
        rows: heldCoverageSource
          ? [{ id: "src-cov", key: "utp_cov", kbId: "kb-1" }]
          : [],
      };
    }

    return { rows: [] };
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.env.UTOPIA_API_URL = process.env.UTOPIA_API_URL ?? "";
});

const REPORT = {
  commit: "c".repeat(40),
  report: {
    tests: [
      {
        id: "src/a.test.ts::counts rounds",
        name: "counts rounds",
        file: "src/a.test.ts",
        startLine: 4,
      },
    ],
    results: [],
  },
};

const anchoredReport = (spec: string) => ({
  ...REPORT,
  report: {
    commit: "b".repeat(40),
    tests: [{ ...REPORT.report.tests[0], spec }],
    results: [
      { id: "src/a.test.ts::counts rounds", passed: true, covered: [] },
    ],
  },
});

async function linkedWhenReportNames(commit: string | undefined) {
  const { report } = anchoredReport("specs/count/spec.md#1");

  await mirrorReportFor("re-cinq/lore", {
    ...REPORT,
    report: { ...report, commit },
  });

  return {
    reads: sourceReads,
    validated: (bodies.filter(testItemPush)[0].s as unknown[][]).filter(
      (row) => row[2] === "validated_by",
    ),
  };
}

const holdingTheRepoAs = (held: string) => {
  const query = pool.query.getMockImplementation();

  pool.query.mockImplementation(async (sql: string, params: unknown[] = []) =>
    /SELECT full_name FROM lore\.repos WHERE lower\(full_name\)/.test(sql)
      ? { rows: [{ full_name: held }] }
      : query?.(sql, params),
  );
};

const spellingsSent = () => [
  ...new Set(
    bodies.flatMap(
      (body) => JSON.stringify(body).match(/re-cinq\/lore/gi) ?? [],
    ),
  ),
];

const CODE = {
  files: [
    {
      path: "src/x/b.ts",
      content: "export function advance(state: number) {\n  return state;\n}\n",
    },
  ],
};

describe("mirrorReportFor", () => {
  it("pushes test:src/a.test.ts#483b3bb1 to the test-coverage source src-cov under utp_cov", async () => {
    await mirrorReportFor("re-cinq/lore", REPORT);

    expect({
      seen,
      pushed: bodies.map((body) => body.external_id),
    }).toEqual({
      seen: [
        "POST /api/v1/sources/src-cov/statements Bearer utp_cov",
        "POST /api/v1/sources/src-cov/statements Bearer utp_cov",
      ],
      pushed: [
        "test:src/a.test.ts#483b3bb1",
        "test:src/a.test.ts#483b3bb1.lines",
      ],
    });
  });

  it("creates the statements source test-coverage in kb-1 first when re-cinq/lore has none, then pushes through it", async () => {
    heldCoverageSource = false;

    await mirrorReportFor("re-cinq/lore", REPORT);

    expect({ seen, created: bodies[0] }).toEqual({
      seen: [
        "POST /api/v1/kbs/kb-1/sources Bearer utp_pat_lore",
        "POST /api/v1/sources/src-new/statements Bearer utp_new",
        "POST /api/v1/sources/src-new/statements Bearer utp_new",
      ],
      created: {
        kind: "statements",
        name: "test-coverage",
        config: { names: "identity" },
      },
    });
  });

  it("rejects naming test:src/a.test.ts#483b3bb1 when Utopia answers duplicate", async () => {
    answer = { action: "duplicate" };

    await expect(mirrorReportFor("re-cinq/lore", REPORT)).rejects.toThrow(
      /^2 of 2 items failed: test:src\/a\.test\.ts#483b3bb1(\.lines)?: duplicate, another document in the knowledge base holds the same content$/,
    );
  });

  it("links the passed test anchored at specs/count/spec.md#1 to re-cinq/lore:specs/count/spec.md#s:fr2, the spec read at bbb…, the commit the report ran at, not the delta's ccc…", async () => {
    await mirrorReportFor(
      "re-cinq/lore",
      anchoredReport("specs/count/spec.md#1"),
    );

    expect({
      reads: sourceReads,
      validated: (bodies.filter(testItemPush)[0].s as unknown[][]).filter(
        (row) => row[2] === "validated_by",
      ),
    }).toEqual({
      reads: [`specs/count/spec.md@${"b".repeat(40)}`],
      validated: [
        [
          null,
          "re-cinq/lore:specs/count/spec.md#s:fr2",
          "validated_by",
          "re-cinq/lore:src/a.test.ts::counts rounds",
          null,
          {},
          null,
          null,
        ],
      ],
    });
  });

  it("names the test and the statement it validates re-cinq/Lore, as Lore holds the repo, for a report sent as re-cinq/lore, and keeps re-cinq/lore for the report's coverage ledger and the code graph's definitions", async () => {
    holdingTheRepoAs("re-cinq/Lore");
    graph.client = {};
    graph.readFor.length = 0;

    await mirrorReportFor(
      "re-cinq/lore",
      anchoredReport("specs/count/spec.md#1"),
    );
    graph.client = null;

    expect({
      sent: spellingsSent(),
      ledger: [
        ...new Set(
          pool.query.mock.calls
            .filter(([sql]) => /pipeline\.ingest_state/.test(String(sql)))
            .map(([, params]) => (params as unknown[])[0]),
        ),
      ],
      graph: graph.readFor,
    }).toEqual({
      sent: ["re-cinq/Lore"],
      ledger: ["re-cinq/lore"],
      graph: ["re-cinq/lore"],
    });
  });

  it("reads no spec and links no statement for an anchored test of a report that names no commit it ran at", async () => {
    expect(await linkedWhenReportNames(undefined)).toEqual({
      reads: [],
      validated: [],
    });
  });

  it("reads no spec and links no statement for an anchored test of a report that names the branch main instead of a commit", async () => {
    expect(await linkedWhenReportNames("main")).toEqual({
      reads: [],
      validated: [],
    });
  });

  it("pushes nothing and rejects when reading an anchored spec at the report's commit fails", async () => {
    await expect(
      mirrorReportFor("re-cinq/lore", anchoredReport("specs/busy/spec.md#0")),
    ).rejects.toThrow("GitHub answered 503");
    expect(seen).toEqual([]);
  });

  it("calls Utopia for nothing when the report names no test", async () => {
    await mirrorReportFor("re-cinq/lore", {
      ...REPORT,
      report: { tests: [], results: [] },
    });

    expect(seen).toEqual([]);
  });

  it("calls Utopia for nothing on a deployment with no UTOPIA_API_URL", async () => {
    vi.stubEnv("UTOPIA_API_URL", "");

    await mirrorReportFor("re-cinq/lore", REPORT);

    expect(seen).toEqual([]);
  });
});

const COVERING_REPORT = {
  commit: "c".repeat(40),
  report: {
    tests: REPORT.report.tests,
    results: [
      {
        id: "src/a.test.ts::counts rounds",
        passed: true,
        covered: [
          { file: "src/runner.ts", startLine: 2, endLine: 2 },
          { file: "src/gone.ts", startLine: 1, endLine: 4 },
        ],
      },
    ],
  },
};

const publishedCoverage = () => ingestState.get("utopia-coverage") ?? null;

const coversOf = (body: Record<string, unknown>) =>
  (body.s as unknown[][])
    .filter((row) => row[2] === "covers")
    .map((row) => row[3])
    .sort();

describe("mirrorReportFor with no graph store", () => {
  beforeEach(() => {
    vi.stubEnv("LORE_DGRAPH_HTTP", "");
  });

  it("names the covered line 2 of src/runner.ts by Runner.step and covers the unreadable src/gone.ts whole", async () => {
    await mirrorReportFor("re-cinq/lore", COVERING_REPORT);

    expect(coversOf(bodies.filter(testItemPush)[0])).toEqual([
      "re-cinq/lore:src/gone.ts",
      "re-cinq/lore:src/runner.ts#Runner.step",
    ]);
  });

  it("indexes only the ranges that actually landed, by covered source file", async () => {
    await mirrorReportFor("re-cinq/lore", COVERING_REPORT);
    const saved = pool.query.mock.calls.find(([sql]) =>
      String(sql).startsWith("WITH coverage AS"),
    );
    const name = "re-cinq/lore:src/a.test.ts::counts rounds";

    expect(JSON.parse(String(saved?.[1]?.[3]))).toEqual({
      "src/runner.ts": [
        { test: name, ranges: ["src/runner.ts#Runner.step:0-0"] },
      ],
      "src/gone.ts": [{ test: name, ranges: ["src/gone.ts:1-4"] }],
    });
  });

  it("keeps writing the old ledger while coverage indexing is disabled", async () => {
    vi.stubEnv("LORE_UTOPIA_COVERAGE_INDEX", "false");
    await mirrorReportFor("re-cinq/lore", COVERING_REPORT);

    expect({
      indexed: pool.query.mock.calls.some(([sql]) =>
        String(sql).startsWith("WITH coverage AS"),
      ),
      ledger: pool.query.mock.calls.some(
        ([sql, params]) =>
          String(sql).includes("INSERT INTO lore.utopia_pushed_items") &&
          params?.[1] === "test:src/a.test.ts" &&
          params[2]?.length > 0,
      ),
    }).toEqual({ indexed: false, ledger: true });
  });

  it("stops a test file when PostgreSQL loses its lock during a write", async () => {
    const ledger = coverageWriteLedger("re-cinq/lore", pool as never);
    const write = ledger.withTestFileWrite?.(
      "test:src/a.test.ts",
      async (_, beforePush) => {
        const [, onError] = pool.__client.on.mock.lastCall ?? [];

        onError(new Error("database failed over"));
        await beforePush();
      },
    );

    await expect(write).rejects.toMatchObject({ code: "08006" });
    expect(pool.__client.release).toHaveBeenLastCalledWith(true);
  });

  it("retries a ledger write whose coverage connection failed after the push", async () => {
    const ledger = coverageWriteLedger("re-cinq/lore", pool as never);
    const write = ledger.withTestFileWrite?.(
      "test:src/a.test.ts",
      async (_, beforePush) => {
        await beforePush();
        const [, onError] = pool.__client.on.mock.lastCall ?? [];

        onError(new Error("database failed over"));
        throw new Error(
          "Client has encountered a connection error and is not queryable",
        );
      },
    );

    await expect(write).rejects.toMatchObject({ code: "08006" });
  });

  it("reads src/runner.ts and src/gone.ts at the report's commit", async () => {
    await mirrorReportFor("re-cinq/lore", COVERING_REPORT);

    expect(sourceReads.sort()).toEqual([
      `src/gone.ts@${"c".repeat(40)}`,
      `src/runner.ts@${"c".repeat(40)}`,
    ]);
  });

  it("reads no source when the report's results cover nothing", async () => {
    await mirrorReportFor("re-cinq/lore", REPORT);

    expect(sourceReads).toEqual([]);
  });

  it("records ccc… as the commit re-cinq/lore's mirrored coverage is expressed in once the covering report is pushed", async () => {
    await mirrorReportFor("re-cinq/lore", COVERING_REPORT);

    expect(publishedCoverage()).toBe("c".repeat(40));
  });

  it("records no coverage commit when an item of the covering report fails to push", async () => {
    answer = { action: "duplicate" };

    await mirrorReportFor("re-cinq/lore", COVERING_REPORT).catch(
      () => undefined,
    );

    expect(publishedCoverage()).toBeNull();
  });

  it("records ccc… once the test's item, answered 503 twice, lands on its second push, the .lines item that landed pushed once", async () => {
    busyTestItemPushesLeft = 2;

    await mirrorReportFor("re-cinq/lore", COVERING_REPORT);
    const pushedIds = bodies.flatMap((body) =>
      typeof body.external_id === "string" ? [body.external_id] : [],
    );
    const linesPushes = pushedIds.filter((id) => id.endsWith(".lines"));

    expect({
      published: publishedCoverage(),
      item: pushedIds.length - linesPushes.length,
      lines: linesPushes.length,
    }).toEqual({ published: "c".repeat(40), item: 3, lines: 1 });
  });

  it("withdraws the recorded coverage commit when a later covering report fails to push", async () => {
    await mirrorReportFor("re-cinq/lore", COVERING_REPORT);
    answer = { action: "duplicate" };

    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      commit: "d".repeat(40),
    }).catch(() => undefined);

    expect(publishedCoverage()).toBeNull();
  });

  it("records the coverage commit of a report sent in two parts only once its last part is pushed", async () => {
    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 1, total: 2 },
    });
    const afterFirst = publishedCoverage();

    await mirrorReportFor("re-cinq/lore", {
      ...REPORT,
      part: { seq: 2, total: 2 },
    });

    expect({ afterFirst, afterLast: publishedCoverage() }).toEqual({
      afterFirst: null,
      afterLast: "c".repeat(40),
    });
  });

  it("records no coverage commit for a report sent in two parts whose first part failed to push", async () => {
    answer = { action: "duplicate" };
    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 1, total: 2 },
    }).catch(() => undefined);
    answer = { action: "created" };

    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 2, total: 2 },
    });

    expect(publishedCoverage()).toBeNull();
  });

  it("records no coverage commit for a report sent in three parts whose part 2 never reached the mirror", async () => {
    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 1, total: 3 },
    });

    await mirrorReportFor("re-cinq/lore", {
      ...REPORT,
      part: { seq: 3, total: 3 },
    });

    expect(publishedCoverage()).toBeNull();
  });

  it("records ccc… for a report sent in three parts whose part 2 CI sent twice", async () => {
    for (const seq of [1, 2, 2, 3]) {
      await mirrorReportFor("re-cinq/lore", {
        ...COVERING_REPORT,
        part: { seq, total: 3 },
      });
    }

    expect(publishedCoverage()).toBe("c".repeat(40));
  });

  it("records ccc… for a report sent in three parts that all reached the mirror in order", async () => {
    for (const seq of [1, 2, 3]) {
      await mirrorReportFor("re-cinq/lore", {
        ...COVERING_REPORT,
        part: { seq, total: 3 },
      });
    }

    expect(publishedCoverage()).toBe("c".repeat(40));
  });

  it("keeps ccc… as the coverage commit when a report at ddd… that names no test follows the covering report", async () => {
    await mirrorReportFor("re-cinq/lore", COVERING_REPORT);

    await mirrorReportFor("re-cinq/lore", {
      commit: "d".repeat(40),
      report: { tests: [], results: [] },
    });

    expect(publishedCoverage()).toBe("c".repeat(40));
  });

  it("records ccc… for a report sent in two parts when a report at ddd… that names no test arrived between them", async () => {
    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 1, total: 2 },
    });
    await mirrorReportFor("re-cinq/lore", {
      commit: "d".repeat(40),
      report: { tests: [], results: [] },
    });

    await mirrorReportFor("re-cinq/lore", {
      ...REPORT,
      part: { seq: 2, total: 2 },
    });

    expect(publishedCoverage()).toBe("c".repeat(40));
  });

  it("records no coverage commit for a report that covered no line", async () => {
    await mirrorReportFor("re-cinq/lore", REPORT);

    expect(publishedCoverage()).toBeNull();
  });
});

const C = "c".repeat(40);
const D = "d".repeat(40);
const DAY_MS = 24 * 60 * 60_000;
const atMs = (now: number) => ({ now: () => now });

describe("mirrorReportFor a part that fails", () => {
  beforeEach(() => {
    vi.stubEnv("LORE_DGRAPH_HTTP", "");
  });

  it("rejects part 1 of report ccc… whose test item got no answer and keeps the report pending, so sending it again and then part 2 records ccc…", async () => {
    droppedTestItemPushesLeft = 3;
    const first = {
      ...COVERING_REPORT,
      part: { seq: 1, total: 2 },
      arrivedAt: 0,
    };

    const failed = await mirrorReportFor("re-cinq/lore", first, atMs(0)).then(
      () => false,
      () => true,
    );
    const pendingAfterFailure = ingestState.get("utopia-coverage-pending");

    await mirrorReportFor("re-cinq/lore", first, atMs(30_000));
    await mirrorReportFor(
      "re-cinq/lore",
      { ...REPORT, part: { seq: 2, total: 2 }, arrivedAt: 0 },
      atMs(31_000),
    );

    expect({
      failed,
      pendingAfterFailure,
      published: publishedCoverage(),
    }).toEqual({
      failed: true,
      pendingAfterFailure: C,
      published: C,
    });
  });

  it("begins report ccc… once when its part 1, which got no answer, is sent again", async () => {
    droppedTestItemPushesLeft = 3;
    const first = {
      ...COVERING_REPORT,
      part: { seq: 1, total: 2 },
      arrivedAt: 0,
    };

    await mirrorReportFor("re-cinq/lore", first, atMs(0)).catch(
      () => undefined,
    );
    await mirrorReportFor("re-cinq/lore", first, atMs(30_000));

    expect(
      pool.query.mock.calls
        .map(([sql, params]) => [String(sql), params as unknown[] | undefined])
        .filter(
          ([sql, params]) =>
            /^\s*INSERT/.test(sql as string) &&
            (params as unknown[] | undefined)?.[1] === "utopia-coverage-began",
        )
        .map(([, params]) => (params as unknown[])[2]),
    ).toEqual([C]);
  });

  it("begins report ccc… at the time CI sent its part 1, not when the worker took it", async () => {
    await mirrorReportFor(
      "re-cinq/lore",
      { ...COVERING_REPORT, part: { seq: 1, total: 2 }, arrivedAt: 5_000 },
      atMs(90_000),
    );

    expect(
      pool.query.mock.calls
        .filter(([sql]) => /^\s*INSERT/.test(String(sql)))
        .map(([, params]) => params as unknown[] | undefined)
        .filter((params) => params?.[1] === "utopia-coverage-began")
        .map((params) => params?.[3]),
    ).toEqual([5_000]);
  });

  it("withdraws report ccc… when Utopia refuses part 1's test item with 400", async () => {
    refusedTestItemStatus = 400;

    await mirrorReportFor(
      "re-cinq/lore",
      { ...COVERING_REPORT, part: { seq: 1, total: 2 }, arrivedAt: 0 },
      atMs(0),
    ).catch(() => undefined);

    expect(ingestState.get("utopia-coverage-pending")).toBeUndefined();
  });

  it("withdraws report ccc… when part 1's test item still gets no answer a day after CI sent it", async () => {
    droppedTestItemPushesLeft = Number.POSITIVE_INFINITY;

    await mirrorReportFor(
      "re-cinq/lore",
      { ...COVERING_REPORT, part: { seq: 1, total: 2 }, arrivedAt: 0 },
      atMs(DAY_MS),
    ).catch(() => undefined);

    expect(ingestState.get("utopia-coverage-pending")).toBeUndefined();
  });

  it("keeps report ccc… pending when Utopia answers 503 to part 1's test item a minute short of a day after CI sent it", async () => {
    busyTestItemPushesLeft = Number.POSITIVE_INFINITY;

    await mirrorReportFor(
      "re-cinq/lore",
      { ...COVERING_REPORT, part: { seq: 1, total: 2 }, arrivedAt: 0 },
      atMs(DAY_MS - 60_000),
    ).catch(() => undefined);

    expect(ingestState.get("utopia-coverage-pending")).toBe(C);
  });

  it("pushes nothing of part 2 of report ccc… sent in upload run-a once upload run-b of ccc… began under its upload, and keeps run-b pending", async () => {
    ingestState.set("utopia-coverage-began", C);
    ingestState.set("utopia-coverage-began-report", `${C}~run-b`);
    ingestState.set("utopia-coverage-pending", `${C}~run-b`);
    ingestState.set("utopia-coverage-part", `${C}~run-a@1`);

    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 2, total: 2 },
      upload: "run-a",
    });

    expect({
      pushes: bodies.filter(testItemPush).length,
      pending: ingestState.get("utopia-coverage-pending"),
    }).toEqual({ pushes: 0, pending: `${C}~run-b` });
  });

  it("pushes nothing of part 3 of report ccc… sent in upload run-a when its part 2 was lost, logs it as held back, and withdraws its own pending report", async () => {
    const warned = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);

    ingestState.set("utopia-coverage-began", C);
    ingestState.set("utopia-coverage-began-report", C);
    ingestState.set("utopia-coverage-pending", C);
    ingestState.set("utopia-coverage-part", `${C}@1`);

    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 3, total: 3 },
      upload: "run-a",
    });

    expect({
      pushes: bodies.filter(testItemPush).length,
      pending: ingestState.get("utopia-coverage-pending"),
      heldBack: warned.mock.calls.some(([line]) =>
        String(line).includes("part 3/3: held back"),
      ),
    }).toEqual({ pushes: 0, pending: undefined, heldBack: true });
  });

  it("publishes ccc… once both parts of report ccc… sent in upload run-a were pushed", async () => {
    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 1, total: 2 },
      upload: "run-a",
    });
    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 2, total: 2 },
      upload: "run-a",
    });

    expect(publishedCoverage()).toBe(C);
  });

  it("pushes nothing of part 2 of the older report ccc… once report ddd… began, and keeps ddd… published and as the report that began", async () => {
    ingestState.set("utopia-coverage-began", D);
    ingestState.set("utopia-coverage", D);

    await mirrorReportFor(
      "re-cinq/lore",
      { ...COVERING_REPORT, part: { seq: 2, total: 2 }, arrivedAt: 0 },
      atMs(0),
    );

    expect({
      pushes: bodies.filter(testItemPush).length,
      published: publishedCoverage(),
      began: ingestState.get("utopia-coverage-began"),
    }).toEqual({ pushes: 0, published: D, began: D });
  });

  it("leaves report ddd…'s pending state in place when the last part of report ccc… lands after ddd… began", async () => {
    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 1, total: 2 },
    });
    ingestState.set("utopia-coverage-began", D);
    ingestState.set("utopia-coverage-pending", D);

    await mirrorReportFor("re-cinq/lore", {
      ...REPORT,
      part: { seq: 2, total: 2 },
    });

    expect({
      pending: ingestState.get("utopia-coverage-pending"),
      published: publishedCoverage(),
    }).toEqual({ pending: D, published: null });
  });

  it("records ddd… for report ddd… sent in two parts when part 2 of the older report ccc… lands between them", async () => {
    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 1, total: 3 },
    });
    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      commit: D,
      part: { seq: 1, total: 2 },
    });
    await mirrorReportFor("re-cinq/lore", {
      ...REPORT,
      part: { seq: 2, total: 3 },
    });

    await mirrorReportFor("re-cinq/lore", {
      ...REPORT,
      commit: D,
      part: { seq: 2, total: 2 },
    });

    expect(publishedCoverage()).toBe(D);
  });
});

describe("mirrorReportFor a part whose lease another worker took", () => {
  const LEASE_LOST = new LeaseLost({ id: "1", repo: "re-cinq/lore" });

  beforeEach(() => {
    vi.stubEnv("LORE_DGRAPH_HTTP", "");
  });

  it("pushes nothing to Utopia and begins no report ccc… when the part was taken before its first write", async () => {
    const failure = await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 1, total: 2 },
      arrivedAt: 0,
      fence: () => Promise.reject(LEASE_LOST),
    }).catch((error: unknown) => error);

    expect({
      failure,
      pushes: bodies.length,
      began: ingestState.get("utopia-coverage-began"),
    }).toEqual({ failure: LEASE_LOST, pushes: 0, began: undefined });
  });

  it("begins no report ccc… and pushes nothing when the part was taken while the repo's name was read, after the fence before it had passed", async () => {
    const namesRead = () =>
      pool.query.mock.calls.filter(([sql]) =>
        /FROM lore\.repos WHERE lower\(full_name\)/.test(String(sql)),
      ).length;
    const readBefore = namesRead();

    const failure = await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 1, total: 2 },
      arrivedAt: 0,
      fence: () =>
        namesRead() > readBefore
          ? Promise.reject(LEASE_LOST)
          : Promise.resolve(),
    }).catch((error: unknown) => error);

    expect({
      failure,
      pushes: bodies.length,
      began: ingestState.get("utopia-coverage-began"),
    }).toEqual({ failure: LEASE_LOST, pushes: 0, began: undefined });
  });

  it("keeps report ccc… pending and records neither part 1 nor its pushed ids when the part was taken during its push", async () => {
    const saved = () =>
      pool.query.mock.calls.filter(([sql]) =>
        /INSERT INTO lore\.utopia_pushed_items/.test(String(sql)),
      ).length;
    const savedBefore = saved();

    const failure = await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 1, total: 2 },
      arrivedAt: 0,
      fence: () =>
        bodies.length > 0 ? Promise.reject(LEASE_LOST) : Promise.resolve(),
    }).catch((error: unknown) => error);

    expect({
      failure,
      pending: ingestState.get("utopia-coverage-pending"),
      part: ingestState.get("utopia-coverage-part"),
      savedIds: saved() - savedBefore,
    }).toEqual({
      failure: LEASE_LOST,
      pending: C,
      part: undefined,
      savedIds: 0,
    });
  });

  it("records no part 1 and keeps report ccc… pending when the part was taken after its push, before the ledger was settled", async () => {
    let checks = 0;

    const failure = await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      report: { tests: [], results: [] },
      part: { seq: 1, total: 2 },
      arrivedAt: 0,
      fence: () =>
        checks++ >= 1 ? Promise.reject(LEASE_LOST) : Promise.resolve(),
    }).catch((error: unknown) => error);

    expect({
      failure,
      pushes: bodies.length,
      pending: ingestState.get("utopia-coverage-pending"),
      part: ingestState.get("utopia-coverage-part"),
    }).toEqual({ failure: LEASE_LOST, pushes: 0, pending: C, part: undefined });
  });

  it("pushes no item of src/b.test.ts once the part was taken while Utopia refused src/a.test.ts's items", async () => {
    refusedTestItemStatus = 400;
    const second = { ...REPORT.report.tests[0], file: "src/b.test.ts" };

    await mirrorReportFor("re-cinq/lore", {
      ...REPORT,
      report: {
        tests: [
          REPORT.report.tests[0],
          { ...second, id: "src/b.test.ts::counts rounds" },
        ],
        results: [],
      },
      fence: () =>
        bodies.length > 0 ? Promise.reject(LEASE_LOST) : Promise.resolve(),
    }).catch(() => undefined);

    expect(
      bodies
        .map((body) => String(body.external_id ?? ""))
        .filter((id) => id.includes("src/b.test.ts")),
    ).toEqual([]);
  });

  it("stops src/a.test.ts's first HTTP retry once another worker has the part", async () => {
    busyTestItemPushesLeft = 1;
    busyStatus = 503;

    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      fence: () =>
        bodies.length > 0 ? Promise.reject(LEASE_LOST) : Promise.resolve(),
    }).catch(() => undefined);

    expect(
      bodies
        .map((body) => body.external_id)
        .filter((id) => id === "test:src/a.test.ts#483b3bb1"),
    ).toEqual(["test:src/a.test.ts#483b3bb1"]);
  });

  it("rejects part 1 with SQLSTATE 57P03 and keeps report ccc… pending when the lease could not be renewed during its push, though Postgres answered again after", async () => {
    const gone = Object.assign(new Error("terminating connection"), {
      code: "57P03",
    });
    let failsLeft = 3;

    const failure = await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 1, total: 2 },
      arrivedAt: 0,
      fence: () => {
        const fails = failsLeft > 0 && ingestState.has("utopia-coverage-began");

        failsLeft -= fails ? 1 : 0;

        return fails ? Promise.reject(gone) : Promise.resolve();
      },
    }).catch((error: unknown) => error);

    expect({
      code: (failure as { code?: string }).code,
      pending: ingestState.get("utopia-coverage-pending"),
    }).toEqual({ code: "57P03", pending: C });
  });

  it("does not withdraw report ccc… when Utopia refused part 1 after the part was taken", async () => {
    refusedTestItemStatus = 400;

    await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      part: { seq: 1, total: 2 },
      arrivedAt: 0,
      fence: () =>
        bodies.length > 0 ? Promise.reject(LEASE_LOST) : Promise.resolve(),
    }).catch(() => undefined);

    expect(ingestState.get("utopia-coverage-pending")).toBe(C);
  });
});

describe("mirrorReportFor a part whose tombstones need a sweep", () => {
  beforeEach(() => {
    vi.stubEnv("LORE_DGRAPH_HTTP", "");
    pushedItems.set("test:src/a.test.ts", ["test:src/a.test.ts#old"]);
  });

  it("records re-cinq/lore's sweep as owed under sweep:docs and calls no cleanup of src-cov", async () => {
    await mirrorReportFor("re-cinq/lore", COVERING_REPORT);

    expect({
      cleanups: seen.filter((call) => call.includes("/missing/cleanup")).length,
      owed: (pushedItems.get("sweep:docs") ?? []).length,
    }).toEqual({ cleanups: 0, owed: 1 });
  });

  it("records no owed sweep under sweep:docs when the part was taken after src/a.test.ts's items were pushed", async () => {
    const failure = await mirrorReportFor("re-cinq/lore", {
      ...COVERING_REPORT,
      fence: () =>
        bodies.some((body) => body.deleted === true)
          ? Promise.reject(new LeaseLost({ id: "1", repo: "re-cinq/lore" }))
          : Promise.resolve(),
    }).catch((error: unknown) => error);

    expect({
      lost: failure instanceof LeaseLost,
      owed: pushedItems.get("sweep:docs") ?? [],
    }).toEqual({ lost: true, owed: [] });
  });

  it("seals report ccc… instead of publishing it while the sweep is owed", async () => {
    await mirrorReportFor("re-cinq/lore", COVERING_REPORT);

    expect({
      published: publishedCoverage(),
      sealed: ingestState.get("utopia-coverage-sealed"),
    }).toEqual({ published: null, sealed: C });
  });

  it("publishes the sealed report ccc… once the owed sweep is paid and the report is finished again", async () => {
    await mirrorReportFor("re-cinq/lore", COVERING_REPORT);
    pushedItems.set("sweep:docs", []);

    await coverageLedger(pool as never, "re-cinq/lore", C).finish();

    expect({
      published: publishedCoverage(),
      sealed: ingestState.get("utopia-coverage-sealed"),
    }).toEqual({ published: C, sealed: undefined });
  });

  it("rejects the part when the owed sweep cannot be recorded, keeping report ccc… pending", async () => {
    const recorded = pool.query.getMockImplementation();

    pool.query.mockImplementation(
      async (sql: string, params: unknown[] = []) => {
        const refused =
          /^\s*INSERT/.test(sql) && (params as unknown[])[1] === "sweep:docs";

        enforceTrue(!refused, Error, "connection terminated");

        return recorded!(sql, params);
      },
    );

    await expect(
      mirrorReportFor("re-cinq/lore", COVERING_REPORT),
    ).rejects.toThrow("connection terminated");
    expect(ingestState.get("utopia-coverage-pending")).toBe(C);
  });

  it("keeps test:src/a.test.ts's old ids when the owed sweep cannot be recorded, so the next send tombstones them again", async () => {
    const recorded = pool.query.getMockImplementation();

    pool.query.mockImplementation(
      async (sql: string, params: unknown[] = []) => {
        const refused =
          /^\s*INSERT/.test(sql) && (params as unknown[])[1] === "sweep:docs";

        enforceTrue(!refused, Error, "connection terminated");

        return recorded!(sql, params);
      },
    );

    await mirrorReportFor("re-cinq/lore", COVERING_REPORT).catch(
      () => undefined,
    );

    expect(pushedItems.get("test:src/a.test.ts")).toEqual([
      "test:src/a.test.ts#old",
    ]);
  });
});

describe("unmirrorTestFilesFor", () => {
  it("posts a tombstone for every test:src/a.test.ts item the ledger holds and the legacy file id to src-cov, then sweeps the source", async () => {
    pool.query.mockImplementation(async (sql: string) => {
      if (/FROM lore\.utopia_kind_sources/.test(sql)) {
        return { rows: [{ id: "src-cov", key: "utp_cov", kbId: "kb-1" }] };
      }

      if (/FROM lore\.utopia_pushed_items/.test(sql)) {
        return { rows: [{ external_ids: ["test:src/a.test.ts#483b3bb1"] }] };
      }

      return { rows: [] };
    });

    await unmirrorTestFilesFor("re-cinq/lore", ["src/a.test.ts"]);

    expect({ seen, bodies }).toEqual({
      seen: [
        "POST /api/v1/sources/src-cov/statements Bearer utp_cov",
        "POST /api/v1/sources/src-cov/statements Bearer utp_cov",
        "POST /api/v1/kbs/kb-1/sources/src-cov/missing/cleanup Bearer utp_pat_lore",
      ],
      bodies: [
        { external_id: "test:src/a.test.ts#483b3bb1", deleted: true },
        { external_id: "test:src/a.test.ts", deleted: true },
        {},
      ],
    });
  });
});

describe("unmirrorTestFilesFor when the sweep fails", () => {
  it("records the repo's sweep as owed under sweep:docs when the cleanup after src/a.test.ts's tombstones answers 503", async () => {
    cleanupStatus = 503;

    await expect(
      unmirrorTestFilesFor("re-cinq/lore", ["src/a.test.ts"]),
    ).rejects.toThrow('utopia answered 503: {"action":"created"}');

    expect(
      pool.query.mock.calls
        .map(([, params]) => (params as unknown[] | undefined)?.[1])
        .filter((key) => key === "sweep:docs"),
    ).toEqual(["sweep:docs"]);
  });
});

describe("tombstoneOwedTestFiles", () => {
  const ledgerHolds = (ids: string[]) =>
    pool.query.mockImplementation(async (sql: string) => {
      if (/FROM lore\.utopia_kind_sources/.test(sql)) {
        return { rows: [{ id: "src-cov", key: "utp_cov", kbId: "kb-1" }] };
      }

      if (/FROM lore\.utopia_pushed_items/.test(sql)) {
        return { rows: [{ external_ids: ids }] };
      }

      return { rows: [] };
    });
  const writes = () =>
    pool.query.mock.calls
      .filter(([sql]) =>
        /INSERT INTO lore\.utopia_pushed_items/i.test(String(sql)),
      )
      .map(([, params]) => (params as unknown[] | undefined) ?? []);
  const keysWritten = () =>
    writes()
      .map((params) => params[1])
      .filter((key) => key === "sweep:docs" || key === "test:src/a.test.ts");

  it("posts and writes nothing for src/a.test.ts on a deployment with no UTOPIA_API_URL", async () => {
    vi.stubEnv("UTOPIA_API_URL", "");
    ledgerHolds(["test:src/a.test.ts#483b3bb1"]);

    await tombstoneOwedTestFiles("re-cinq/lore", ["src/a.test.ts"]);

    expect({
      writes: writes(),
      cleanups: seen.filter((line) => line.includes("/missing/cleanup")),
    }).toEqual({ writes: [], cleanups: [] });
  });

  it("records the sweep of src/a.test.ts's tombstones as owed before its ledger row is cleared, and sweeps nothing itself", async () => {
    ledgerHolds(["test:src/a.test.ts#483b3bb1"]);

    await tombstoneOwedTestFiles("re-cinq/lore", ["src/a.test.ts"]);
    const keys = keysWritten();

    expect({
      owedBeforeCleared: keys
        .slice(0, keys.indexOf("test:src/a.test.ts"))
        .includes("sweep:docs"),
      cleanups: seen.filter((line) => line.includes("/missing/cleanup")),
    }).toEqual({ owedBeforeCleared: true, cleanups: [] });
  });

  it("resolves and keeps test:src/a.test.ts#483b3bb1 pending when Utopia answers 503 to its tombstone", async () => {
    ledgerHolds(["test:src/a.test.ts#483b3bb1"]);
    busyTestItemPushesLeft = 1_000;
    busyStatus = 503;

    await tombstoneOwedTestFiles("re-cinq/lore", ["src/a.test.ts"]);

    expect(
      writes()
        .filter((params) => params[1] === "/tombstone:test:src/a.test.ts")
        .map((params) => params[2]),
    ).toEqual([["test:src/a.test.ts#483b3bb1", "test:src/a.test.ts"]]);
  });
});

describe("mirrorCodeFor", () => {
  it("pushes code:src/x/b.ts to the test-coverage source src-cov under utp_cov", async () => {
    await mirrorCodeFor("re-cinq/lore", CODE);

    expect({
      seen,
      pushed: bodies.map((body) => body.external_id),
    }).toEqual({
      seen: ["POST /api/v1/sources/src-cov/statements Bearer utp_cov"],
      pushed: ["code:src/x/b.ts"],
    });
  });
});

describe("mirrorCodeFor a repo Lore holds in another case", () => {
  it("names src/x/b.ts's items re-cinq/Lore, as Lore holds the repo, for a delta sent as re-cinq/lore", async () => {
    holdingTheRepoAs("re-cinq/Lore");

    await mirrorCodeFor("re-cinq/lore", CODE);

    expect(spellingsSent()).toEqual(["re-cinq/Lore"]);
  });
});

describe("unmirrorCodeFor", () => {
  it("posts the code:src/x/b.ts tombstone to src-cov, then sweeps the source with the deployment token", async () => {
    await unmirrorCodeFor("re-cinq/lore", ["src/x/b.ts"]);

    expect({ seen, bodies }).toEqual({
      seen: [
        "POST /api/v1/sources/src-cov/statements Bearer utp_cov",
        "POST /api/v1/kbs/kb-1/sources/src-cov/missing/cleanup Bearer utp_pat_lore",
      ],
      bodies: [{ external_id: "code:src/x/b.ts", deleted: true }, {}],
    });
  });
});
