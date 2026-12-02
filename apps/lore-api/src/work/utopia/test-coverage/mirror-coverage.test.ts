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

const ingestStateAnswer = (sql: string, params: unknown[]) => {
  const [, kind, commit] = params as [string, string | string[], string];

  if (/^\s*SELECT/.test(sql)) {
    const held = ingestState.get(kind as string);

    return held ? [{ commit_sha: held }] : [];
  }

  if (/^\s*INSERT/.test(sql)) {
    ingestState.set(kind as string, commit);

    return [];
  }
  (kind as string[]).forEach((each) => ingestState.delete(each));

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
          ontology_version: 12,
          sources_extract_off: true,
          history_sources_split: true,
        },
      }),
    },
  }),
}));

import { coverageLedger } from "../../../outbound/utopia/coverage-baseline.js";
import {
  mirrorCodeFor,
  mirrorReportFor,
  unmirrorCodeFor,
  unmirrorTestFilesFor,
} from "./mirror-coverage.js";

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
  pool.query.mockClear();
  vi.stubEnv("UTOPIA_TOKEN", "utp_pat_lore");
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
    validated: (bodies[0].s as unknown[][]).filter(
      (row) => row[2] === "validated_by",
    ),
  };
}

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
      new Error(
        "2 of 2 items failed: test:src/a.test.ts#483b3bb1: duplicate, another document in the knowledge base holds the same content",
      ),
    );
  });

  it("links the passed test anchored at specs/count/spec.md#1 to re-cinq/lore:specs/count/spec.md#s:fr2, the spec read at bbb…, the commit the report ran at, not the delta's ccc…", async () => {
    await mirrorReportFor(
      "re-cinq/lore",
      anchoredReport("specs/count/spec.md#1"),
    );

    expect({
      reads: sourceReads,
      validated: (bodies[0].s as unknown[][]).filter(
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

    expect(coversOf(bodies[0])).toEqual([
      "re-cinq/lore:src/gone.ts",
      "re-cinq/lore:src/runner.ts#Runner.step",
    ]);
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

  it("records no coverage commit for a report that covered no line", async () => {
    await mirrorReportFor("re-cinq/lore", REPORT);

    expect(publishedCoverage()).toBeNull();
  });
});

function fakeClock(
  sendTakesMs = 0,
  onWait: () => Promise<void> | void = () => undefined,
) {
  let now = 0;
  const waits: number[] = [];

  return {
    waits,
    clock: {
      now: () => now,
      wait: async (ms: number) => {
        waits.push(ms);
        now += ms + sendTakesMs;
        await onWait();
      },
    },
  };
}

const C = "c".repeat(40);

const fileReport = (file: string) => ({
  ...COVERING_REPORT,
  report: {
    tests: [{ ...REPORT.report.tests[0], id: `${file}::counts rounds`, file }],
    results: [
      { ...COVERING_REPORT.report.results[0], id: `${file}::counts rounds` },
    ],
  },
});
const D = "d".repeat(40);

describe("mirrorReportFor sending a failed part again", () => {
  beforeEach(() => {
    vi.stubEnv("LORE_DGRAPH_HTTP", "");
  });

  it("records ccc… after the last part when part 1's test item got no answer twice and part 1, sent again 30 s later, landed", async () => {
    droppedTestItemPushesLeft = 2;
    const { waits, clock } = fakeClock();

    await mirrorReportFor(
      "re-cinq/lore",
      { ...COVERING_REPORT, part: { seq: 1, total: 2 } },
      clock,
    );
    await mirrorReportFor(
      "re-cinq/lore",
      { ...REPORT, part: { seq: 2, total: 2 } },
      clock,
    );

    expect({ waits, published: publishedCoverage() }).toEqual({
      waits: [30_000],
      published: C,
    });
  });

  it("sends a part that keeps getting no answer again after 30, 60, 120 and 240 s, then rejects and records no coverage commit", async () => {
    droppedTestItemPushesLeft = Number.POSITIVE_INFINITY;
    const { waits, clock } = fakeClock();

    await expect(
      mirrorReportFor("re-cinq/lore", COVERING_REPORT, clock),
    ).rejects.toThrow("fetch failed");

    expect({ waits, published: publishedCoverage() }).toEqual({
      waits: [30_000, 60_000, 120_000, 240_000],
      published: null,
    });
  });

  it("keeps ccc… as the time report ccc… began once its failing part was given up", async () => {
    droppedTestItemPushesLeft = Number.POSITIVE_INFINITY;
    const { clock } = fakeClock();

    await mirrorReportFor("re-cinq/lore", COVERING_REPORT, clock).catch(
      () => undefined,
    );

    expect({
      began: ingestState.get("utopia-coverage-began"),
      published: publishedCoverage(),
    }).toEqual({ began: C, published: null });
  });

  it("sends a failing part that arrived 11.6 minutes before its queued mirror started not again, the 30 s wait ending past 12 minutes", async () => {
    droppedTestItemPushesLeft = 2;
    const { waits, clock } = fakeClock();

    await mirrorReportFor(
      "re-cinq/lore",
      { ...COVERING_REPORT, arrivedAt: -696_000 },
      clock,
    ).catch(() => undefined);

    expect({
      waits,
      published: publishedCoverage(),
    }).toEqual({ waits: [], published: null });
  });

  it("sends a part whose test item Utopia refuses with 400 only once and records no coverage commit", async () => {
    refusedTestItemStatus = 400;
    const { waits, clock } = fakeClock();

    await expect(
      mirrorReportFor("re-cinq/lore", COVERING_REPORT, clock),
    ).rejects.toThrow("utopia answered 400");

    expect({ waits, published: publishedCoverage() }).toEqual({
      waits: [],
      published: null,
    });
  });

  it("starts no new send of a failing part later than 12 minutes after it arrived, each send taking 4 minutes", async () => {
    droppedTestItemPushesLeft = Number.POSITIVE_INFINITY;
    const { waits, clock } = fakeClock(4 * 60_000);

    await mirrorReportFor("re-cinq/lore", COVERING_REPORT, clock).catch(
      () => undefined,
    );

    expect(waits).toEqual([30_000, 60_000, 120_000]);
  });

  it("sends a part whose test item Utopia refuses with 400 and a body naming a timeout only once", async () => {
    refusedTestItemStatus = 400;
    answer = { error: "statement timeout" };
    const { waits, clock } = fakeClock();

    await expect(
      mirrorReportFor("re-cinq/lore", COVERING_REPORT, clock),
    ).rejects.toThrow("utopia answered 400");

    expect(waits).toEqual([]);
  });

  it("records ccc… after sending a part of src/a b.test.ts again whose test item Utopia answered 503 four times", async () => {
    busyTestItemPushesLeft = 4;
    const { waits, clock } = fakeClock();

    await mirrorReportFor(
      "re-cinq/lore",
      fileReport("src/a b.test.ts"),
      clock,
    ).catch(() => undefined);

    expect({ waits, published: publishedCoverage() }).toEqual({
      waits: [30_000],
      published: C,
    });
  });

  it("records ccc… after sending a part again whose test item Utopia answered 429 four times", async () => {
    busyTestItemPushesLeft = 4;
    busyStatus = 429;
    const { waits, clock } = fakeClock();

    await mirrorReportFor("re-cinq/lore", COVERING_REPORT, clock);

    expect({ waits, published: publishedCoverage() }).toEqual({
      waits: [30_000],
      published: C,
    });
  });

  it("records ccc… after sending a part again whose test item Utopia answered 500 four times", async () => {
    busyTestItemPushesLeft = 4;
    busyStatus = 500;
    const { waits, clock } = fakeClock();

    await mirrorReportFor("re-cinq/lore", COVERING_REPORT, clock);

    expect({ waits, published: publishedCoverage() }).toEqual({
      waits: [30_000],
      published: C,
    });
  });

  it("logs that the part of re-cinq/lore's test report at ccc… is sent again in 30 s with the reason fetch failed", async () => {
    droppedTestItemPushesLeft = 2;
    const warned = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    const { clock } = fakeClock();

    await mirrorReportFor("re-cinq/lore", COVERING_REPORT, clock);

    expect(warned.mock.calls.map(([line]) => String(line))).toEqual([
      `[utopia-mirror] re-cinq/lore test report at ${C}: sending the part again in 30 s: 1 of 2 items failed: test:src/a.test.ts#483b3bb1: fetch failed`,
    ]);
    warned.mockRestore();
  });

  it("sends a part of src/timeout.test.ts that Utopia answered duplicate only once", async () => {
    answer = { action: "duplicate" };
    const { waits, clock } = fakeClock();

    await mirrorReportFor(
      "re-cinq/lore",
      fileReport("src/timeout.test.ts"),
      clock,
    ).catch(() => undefined);

    expect(waits).toEqual([]);
  });

  it("sends nothing more once the wait before the next send woke later than 12 minutes after the part arrived", async () => {
    droppedTestItemPushesLeft = Number.POSITIVE_INFINITY;
    const { waits, clock } = fakeClock(13 * 60_000);

    await mirrorReportFor("re-cinq/lore", COVERING_REPORT, clock).catch(
      () => undefined,
    );

    expect({
      waits,
      testItemPushes: bodies.filter(testItemPush).length,
    }).toEqual({
      waits: [30_000],
      testItemPushes: 2,
    });
  });

  it("does not send a failing part of report ccc… again once report ddd… began and failed meanwhile", async () => {
    droppedTestItemPushesLeft = Number.POSITIVE_INFINITY;
    const { waits, clock } = fakeClock(0, async () => {
      const newer = coverageLedger(pool as never, "re-cinq/lore", D);

      await newer.begin();
      await newer.forget();
    });

    await mirrorReportFor("re-cinq/lore", COVERING_REPORT, clock).catch(
      () => undefined,
    );

    expect({
      waits,
      testItemPushes: bodies.filter(testItemPush).length,
    }).toEqual({
      waits: [30_000],
      testItemPushes: 2,
    });
  });

  it("sweeps the test-coverage source src-cov before sending again a part whose sweep after a tombstone answered 503, then records ccc…", async () => {
    pushedItems.set("test:src/a.test.ts", ["test:src/a.test.ts#old"]);
    failedCleanupsLeft = 2;
    const { clock } = fakeClock();

    await mirrorReportFor("re-cinq/lore", COVERING_REPORT, clock);

    expect({
      cleanups: seen.filter((call) => call.includes("/missing/cleanup")).length,
      published: publishedCoverage(),
    }).toEqual({ cleanups: 3, published: C });
  });

  it("stops sending a failing part of report ccc… again once report ddd… began, and leaves ddd…'s state in place", async () => {
    droppedTestItemPushesLeft = Number.POSITIVE_INFINITY;
    const { waits, clock } = fakeClock(0, () => {
      ingestState.set("utopia-coverage-began", D);
      ingestState.set("utopia-coverage-pending", D);
    });

    await mirrorReportFor("re-cinq/lore", COVERING_REPORT, clock).catch(
      () => undefined,
    );

    expect({
      waits,
      began: ingestState.get("utopia-coverage-began"),
      pending: ingestState.get("utopia-coverage-pending"),
    }).toEqual({ waits: [30_000], began: D, pending: D });
  });

  it("withdraws the commit ddd… published while a failing part of the older report ccc… waited, and keeps ddd… as the report that began", async () => {
    droppedTestItemPushesLeft = Number.POSITIVE_INFINITY;
    const { clock } = fakeClock(0, () => {
      ingestState.set("utopia-coverage-began", D);
      ingestState.set("utopia-coverage", D);
    });

    await mirrorReportFor("re-cinq/lore", COVERING_REPORT, clock).catch(
      () => undefined,
    );

    expect({
      published: publishedCoverage(),
      began: ingestState.get("utopia-coverage-began"),
    }).toEqual({ published: null, began: D });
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

  it("records re-cinq/lore's sweep as owed under sweep:docs when a part's sweep after a tombstone answered 503 before it was sent again", async () => {
    pushedItems.set("test:src/a.test.ts", ["test:src/a.test.ts#old"]);
    failedCleanupsLeft = 2;
    const { clock } = fakeClock();

    await mirrorReportFor("re-cinq/lore", COVERING_REPORT, clock);

    expect(
      pool.query.mock.calls
        .map(([, params]) => (params as unknown[] | undefined)?.[1])
        .filter((key) => key === "sweep:docs"),
    ).toEqual(["sweep:docs"]);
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
