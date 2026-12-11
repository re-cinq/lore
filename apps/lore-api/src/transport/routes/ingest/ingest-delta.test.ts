import { afterEach, describe, it, expect, vi } from "vitest";
import Hapi from "@hapi/hapi";
import { ingestDeltaRoute, type IngestDeltaDeps } from "./ingest-delta.js";
import type { HeldKind } from "../../../outbound/utopia/pushed-items.js";
import { mirrorOwedPart } from "./ingest-report-mirror.js";

const SHA_A = "a".repeat(40); // eslint-disable-line re-lint/declare-near-use -- paired fixture shas belong together at the head of the file
const SHA_B = "b".repeat(40);

interface Issued {
  sql: string;
  params: unknown[];
}

interface FakeDeps extends IngestDeltaDeps {
  calls: Array<[string, ...unknown[]]>;
  mirrored: Array<[string, ...unknown[]]>;
  ingested: string[];
  audited: Parameters<IngestDeltaDeps["audit"]>[0][];
  owed: Array<[string, unknown]>;
}

function fakeDeps(
  graph: {
    specs?: string[];
    adrs?: string[];
    code?: string[];
    tests?: string[];
  } = {},
  mirrorDoc: IngestDeltaDeps["mirrorDoc"] = async () => undefined,
  mirrorReport: IngestDeltaDeps["mirrorReport"] = async () => undefined,
  mirrorCode: IngestDeltaDeps["mirrorCode"] = async () => undefined,
): FakeDeps {
  const calls: Array<[string, ...unknown[]]> = [];
  const mirrored: Array<[string, ...unknown[]]> = [];
  const ingested: string[] = [];
  const audited: FakeDeps["audited"] = [];
  const recordProjection =
    (name: string): IngestDeltaDeps["projectSpec"] =>
    async (repo, path, content, projection) => {
      calls.push([
        name,
        repo,
        path,
        content,
        ...(projection.force ? ["forced"] : []),
      ]);

      return { projected: true };
    };

  const owed: FakeDeps["owed"] = [];

  return {
    calls,
    mirrored,
    owed,
    ingested,
    audited,
    audit: async (entry) => {
      audited.push(entry);
    },
    markIngested: async (repo) => {
      ingested.push(repo);
    },
    dgraph: () => ({}) as never,
    projectSpec: recordProjection("projectSpec"),
    projectAdr: recordProjection("projectAdr"),
    projectCode: recordProjection("projectCode"),
    listSpecs: async () => graph.specs ?? [],
    listAdrs: async () => graph.adrs ?? [],
    listCode: async () => graph.code ?? [],
    deleteSpec: async (repo, path) => {
      calls.push(["deleteSpec", repo, path]);
    },
    deleteAdr: async (repo, path) => {
      calls.push(["deleteAdr", repo, path]);
    },
    deleteCode: async (repo, path) => {
      calls.push(["deleteCode", repo, path]);
    },
    ingestReport: async (repo, payload) => {
      calls.push(["ingestReport", repo, payload]);

      return {
        kind: "test-report",
        testChunks: 2,
        validatedBy: 1,
        violated: 0,
        coverageNodes: 1,
        coversEdges: 1,
      };
    },
    pruneTests: async (repo, files) => {
      calls.push(["pruneTests", repo, files]);

      return { prunedChunks: files.length };
    },
    listTests: async (repo) => {
      calls.push(["listTests", repo]);

      return graph.tests ?? [];
    },
    defaultBranch: async () => "main",
    mirrorDoc: async (repo, doc) => {
      mirrored.push(["mirrorDoc", repo, doc]);
      await mirrorDoc(repo, doc);
    },
    unmirrorDoc: async (repo, path) => {
      mirrored.push(["unmirrorDoc", repo, path]);
    },
    mirrorReport: async (repo, report) => {
      mirrored.push(["mirrorReport", repo, report]);
      await mirrorReport(repo, report);
    },
    unmirrorTests: async (repo, paths) => {
      mirrored.push(["unmirrorTests", repo, paths]);
    },
    mirrorCode: async (repo, code) => {
      mirrored.push(["mirrorCode", repo, code]);
      await mirrorCode(repo, code);
    },
    unmirrorCode: async (repo, paths) => {
      mirrored.push(["unmirrorCode", repo, paths]);
    },
    heldPaths: async (_repo, kind) => {
      calls.push(["heldPaths", kind]);

      return [];
    },
    pendingTestTombstones: async () => [],
    defaultBranchHead: async () => SHA_B,
    readAt: async () => null,
    async oweReportPart(repo, delta) {
      owed.push([repo, delta]);
      await mirrorOwedPart(this, { repo, delta, arrivedAt: 0 }).catch(
        () => undefined,
      );
    },
  };
}

async function serverWith(
  deps: IngestDeltaDeps,
  resultsBySql: Array<[RegExp, unknown[]]> = [],
  issued: Issued[] = [],
) {
  const server = Hapi.server();

  server.auth.scheme("stub", () => ({
    authenticate: (_request, h) => h.authenticated({ credentials: {} }),
  }));
  server.auth.strategy("bearer-scope", "stub");
  server.auth.default("bearer-scope");
  server.route(ingestDeltaRoute(() => poolWith(resultsBySql, issued), deps));

  return server;
}

function poolWith(resultsBySql: Array<[RegExp, unknown[]]>, issued: Issued[]) {
  return {
    query: async (sql: string, params: unknown[] = []) => {
      issued.push({ sql, params });
      const match = resultsBySql.find(([re]) => re.test(sql));

      return { rows: match ? match[1] : [], rowCount: match?.[1].length ?? 0 };
    },
  } as never;
}

const post = (server: Hapi.Server, payload: Record<string, unknown>) =>
  server.inject({
    method: "POST",
    url: "/api/repos/re-cinq/lore/ingest",
    payload,
  });

const casAdvances: Array<[RegExp, unknown[]]> = [
  [/INSERT INTO pipeline\.ingest_state/, [{ commit_sha: SHA_B }]],
  [/SELECT commit_sha/, [{ commit_sha: SHA_A }]],
];

const casFirstIngest: Array<[RegExp, unknown[]]> = [
  [/INSERT INTO pipeline\.ingest_state/, [{ commit_sha: SHA_B }]],
];

describe("POST /api/repos/{owner}/{repo}/ingest", () => {
  it("projects changed docs, prunes deleted ones, and advances the state", async () => {
    const deps = fakeDeps();
    const issued: Issued[] = [];
    const server = await serverWith(deps, casAdvances, issued);
    const res = await post(server, {
      kind: "specs",
      commit: SHA_B,
      base_commit: SHA_A,
      files: [
        { path: "specs/x/spec.md", content: "# Feature Specification: X\n" },
      ],
      deleted: ["specs/old/spec.md"],
    });
    const body = JSON.parse(res.payload);

    expect(res.statusCode).toBe(200);
    expect(deps.calls).toEqual([
      [
        "projectSpec",
        "re-cinq/lore",
        "specs/x/spec.md",
        "# Feature Specification: X\n",
      ],
      ["deleteSpec", "re-cinq/lore", "specs/old/spec.md"],
    ]);
    expect(body).toMatchObject({
      kind: "specs",
      commit: SHA_B,
      state: "advanced",
      projected: 1,
      deleted: 1,
    });
  });

  it("starts the lag probe for re-cinq/lore as a lore-ingest post once a specs delta settled", async () => {
    const probed: unknown[] = [];
    const deps = {
      ...fakeDeps(),
      probeLag: async (probe: unknown) => {
        probed.push(probe);
      },
    };
    const server = await serverWith(deps, casAdvances);

    await post(server, {
      kind: "specs",
      commit: SHA_B,
      base_commit: SHA_A,
      files: [],
    });

    expect(probed).toEqual([
      {
        repo: "re-cinq/lore",
        trigger: "lore-ingest",
        postedAt: expect.any(Number),
      },
    ]);
  });

  it("starts no lag probe for a settled test report, which the coverage mirror worker sends later", async () => {
    const probed: unknown[] = [];
    const deps = {
      ...fakeDeps(),
      probeLag: async (probe: unknown) => {
        probed.push(probe);
      },
    };
    const server = await serverWith(deps, casAdvances);

    await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      deleted: ["gone.test.ts"],
    });

    expect(probed).toEqual([]);
  });

  it("answers CI as before but starts no lag probe when a push of the specs delta to Utopia failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const probed: unknown[] = [];
    const deps = {
      ...fakeDeps({}, async () => {
        throw new Error("utopia answered 503");
      }),
      probeLag: async (probe: unknown) => {
        probed.push(probe);
      },
    };
    const server = await serverWith(deps, casAdvances);

    const response = await post(server, {
      kind: "specs",
      commit: SHA_B,
      base_commit: SHA_A,
      files: [{ path: "specs/a/spec.md", content: "# A" }],
    });

    expect({ status: response.statusCode, probed }).toEqual({
      status: 200,
      probed: [],
    });
  });

  it("keeps a test report part owed with the time its post reached lore-api", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);

    await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      deleted: ["gone.test.ts"],
    });

    expect(deps.owed).toEqual([
      [
        "re-cinq/lore",
        expect.objectContaining({ receivedAt: expect.any(Number) }),
      ],
    ]);
  });

  it("starts no lag probe for a chunk that leaves the upload pending", async () => {
    const probed: unknown[] = [];
    const deps = {
      ...fakeDeps(),
      probeLag: async (probe: unknown) => {
        probed.push(probe);
      },
    };
    const server = await serverWith(deps, casAdvances);

    await post(server, {
      kind: "specs",
      commit: SHA_B,
      base_commit: SHA_A,
      seq: 1,
      total: 2,
      files: [],
    });

    expect(probed).toEqual([]);
  });

  it("mirrors a projected spec as kind spec at the delta's commit and unmirrors the deleted one", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);

    await post(server, {
      kind: "specs",
      commit: SHA_B,
      base_commit: SHA_A,
      files: [{ path: "specs/x/spec.md", content: "# X\n" }],
      deleted: ["specs/old/spec.md"],
    });

    expect(deps.mirrored).toEqual([
      [
        "mirrorDoc",
        "re-cinq/lore",
        {
          path: "specs/x/spec.md",
          content: "# X\n",
          kind: "spec",
          commit: SHA_B,
        },
      ],
      ["unmirrorDoc", "re-cinq/lore", "specs/old/spec.md"],
    ]);
  });

  it("answers 200 with the projection counted when the mirror throws", async () => {
    const deps = fakeDeps({}, async () => {
      throw new Error("utopia answered 503: busy");
    });
    const server = await serverWith(deps, casAdvances);
    const res = await post(server, {
      kind: "adrs",
      commit: SHA_B,
      base_commit: SHA_A,
      files: [{ path: "adrs/ADR-001.md", content: "# ADR-001\n" }],
    });

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 200,
      body: {
        kind: "adrs",
        commit: SHA_B,
        state: "advanced",
        projected: 1,
        deleted: 0,
        test_chunks: 0,
        pruned_test_files: 0,
      },
    });
  });

  it("mirrors a main code delta's files after projecting them", async () => {
    const projectedBeforeMirror: string[][] = [];
    const deps: FakeDeps = fakeDeps({}, undefined, undefined, async () => {
      projectedBeforeMirror.push(deps.calls.map(([name]) => name));
    });
    const server = await serverWith(deps, casAdvances);
    const files = [{ path: "src/runner.ts", content: "export {};" }];

    await post(server, {
      kind: "code",
      commit: SHA_B,
      base_commit: SHA_A,
      files,
    });

    expect({ mirrored: deps.mirrored, projectedBeforeMirror }).toEqual({
      mirrored: [["mirrorCode", "re-cinq/lore", { files }]],
      projectedBeforeMirror: [["projectCode"]],
    });
  });

  it("tombstones the deleted code files", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);

    await post(server, {
      kind: "code",
      commit: SHA_B,
      base_commit: SHA_A,
      deleted: ["src/gone.ts", "src/old.ts"],
    });

    expect(deps.mirrored).toEqual([
      ["unmirrorCode", "re-cinq/lore", ["src/gone.ts", "src/old.ts"]],
    ]);
  });

  it("answers 200 when the code mirror throws", async () => {
    const deps = fakeDeps({}, undefined, undefined, async () => {
      throw new Error("utopia answered 503: busy");
    });
    const server = await serverWith(deps, casAdvances);
    const res = await post(server, {
      kind: "code",
      commit: SHA_B,
      base_commit: SHA_A,
      files: [{ path: "src/runner.ts", content: "export {};" }],
    });

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 200,
      body: {
        kind: "code",
        commit: SHA_B,
        state: "advanced",
        projected: 1,
        deleted: 0,
        test_chunks: 0,
        pruned_test_files: 0,
      },
    });
  });

  it("routes adr files to the adr projector and adr deletions to the adr prune", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casFirstIngest);

    await post(server, {
      kind: "adrs",
      commit: SHA_B,
      base_commit: null,
      files: [{ path: "adrs/ADR-001.md", content: "# ADR-001\n" }],
      deleted: ["adrs/ADR-000.md"],
    });

    expect(deps.calls).toEqual([
      ["projectAdr", "re-cinq/lore", "adrs/ADR-001.md", "# ADR-001\n"],
      ["deleteAdr", "re-cinq/lore", "adrs/ADR-000.md"],
    ]);
  });

  it("routes src/runner.ts to the code projector and src/old.ts to the code prune", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casFirstIngest);

    await post(server, {
      kind: "code",
      commit: SHA_B,
      base_commit: null,
      files: [{ path: "src/runner.ts", content: "export {};\n" }],
      deleted: ["src/old.ts"],
    });

    expect(deps.calls).toEqual([
      ["projectCode", "re-cinq/lore", "src/runner.ts", "export {};\n"],
      ["deleteCode", "re-cinq/lore", "src/old.ts"],
    ]);
  });

  it("hands a test-report delta to the report ingester and prunes its deleted files", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);
    const report = {
      commit: SHA_B,
      tests: [{ id: "a.test.ts::t", name: "t", file: "a.test.ts" }],
      results: [{ id: "a.test.ts::t", passed: true, covered: [] }],
    };
    const res = await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report,
      deleted: ["gone.test.ts"],
    });

    expect({
      status: res.statusCode,
      calls: deps.calls,
      answer: JSON.parse(res.payload),
      audited: deps.audited,
    }).toEqual({
      status: 200,
      calls: [
        ["ingestReport", "re-cinq/lore", report],
        ["pruneTests", "re-cinq/lore", ["gone.test.ts"]],
      ],
      answer: expect.objectContaining({
        test_chunks: 2,
        pruned_test_files: 1,
      }),
      audited: [
        expect.objectContaining({
          event_type: "spec_trace_ingest",
          repo: "re-cinq/lore",
        }),
      ],
    });
  });

  it("mirrors a main test-report at the delta's commit after projecting it", async () => {
    const projectedBeforeMirror: string[][] = [];
    const deps: FakeDeps = fakeDeps({}, undefined, async () => {
      projectedBeforeMirror.push(deps.calls.map(([name]) => name));
    });
    const server = await serverWith(deps, casAdvances);
    const report = {
      tests: [{ id: "a.test.ts::t", name: "t", file: "a.test.ts" }],
      results: [{ id: "a.test.ts::t", passed: true, covered: [] }],
    };

    await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report,
    });

    expect({ mirrored: deps.mirrored, projectedBeforeMirror }).toEqual({
      mirrored: [
        [
          "mirrorReport",
          "re-cinq/lore",
          { report, commit: SHA_B, arrivedAt: expect.any(Number) },
        ],
      ],
      projectedBeforeMirror: [["ingestReport"]],
    });
  });

  it("projects and mirrors a test-report chunk whose results CI sent as null with no results", async () => {
    expect(await projectedAndMirroredFor({ results: null })).toEqual(
      LISTED_NO_RESULTS,
    );
  });

  it("projects and mirrors a test-report chunk that has no results field with no results", async () => {
    expect(await projectedAndMirroredFor({})).toEqual(LISTED_NO_RESULTS);
  });

  it("tombstones the deleted test files of a test-report delta", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);

    await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      deleted: ["gone.test.ts", "old.test.ts"],
    });

    expect(deps.mirrored).toEqual([
      ["unmirrorTests", "re-cinq/lore", ["gone.test.ts", "old.test.ts"]],
    ]);
  });

  it("answers 200 with test_chunks counted when the report mirror throws", async () => {
    const deps = fakeDeps({}, undefined, async () => {
      throw new Error("utopia answered 503: busy");
    });
    const server = await serverWith(deps, casAdvances);
    const res = await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report: { tests: [], results: [] },
    });

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 200,
      body: {
        kind: "test-report",
        commit: SHA_B,
        state: "advanced",
        projected: 0,
        deleted: 0,
        test_chunks: 2,
        pruned_test_files: 0,
      },
    });
  });

  it("refuses a stale base with a 409 naming the current commit, and projects nothing", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, [
      [/INSERT INTO pipeline\.ingest_state/, []],
      [/SELECT commit_sha/, [{ commit_sha: SHA_B }]],
    ]);
    const res = await post(server, {
      kind: "specs",
      commit: "c".repeat(40),
      base_commit: SHA_A,
      files: [{ path: "specs/x/spec.md", content: "x" }],
    });

    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.payload)).toMatchObject({ current: SHA_B });
    expect(deps.calls).toEqual([]);
  });

  it("advances the state only on the final chunk of a chunked ingest", async () => {
    const deps = fakeDeps();
    const issued: Issued[] = [];
    const server = await serverWith(deps, casAdvances, issued);
    const first = await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      seq: 1,
      total: 2,
      report: { commit: SHA_B, tests: [], results: [] },
    });

    const advancedAfterFirst = issued.some((q) =>
      /INSERT INTO pipeline\.ingest_state/.test(q.sql),
    );
    const last = await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      seq: 2,
      total: 2,
      report: { commit: SHA_B, tests: [], results: [] },
    });

    expect({
      first: JSON.parse(first.payload),
      advancedAfterFirst,
      last: JSON.parse(last.payload),
      advancedAfterLast: issued.some((q) =>
        /INSERT INTO pipeline\.ingest_state/.test(q.sql),
      ),
    }).toEqual({
      first: expect.objectContaining({ state: "pending-chunks" }),
      advancedAfterFirst: false,
      last: expect.objectContaining({ state: "advanced" }),
      advancedAfterLast: true,
    });
  });

  it("stamps the repo as ingested once a delta advances the state", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);

    await post(server, {
      kind: "adrs",
      commit: SHA_B,
      base_commit: SHA_A,
      files: [{ path: "adrs/ADR-001.md", content: "# ADR-001\n" }],
    });

    expect(deps.ingested).toEqual(["re-cinq/lore"]);
  });

  it("stamps the repo only on the final chunk of a chunked ingest", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);
    const chunk = (seq: number) => ({
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      seq,
      total: 2,
      report: { commit: SHA_B, tests: [], results: [] },
    });

    await post(server, chunk(1));
    const stampedAfterFirst = [...deps.ingested];

    await post(server, chunk(2));

    expect({ stampedAfterFirst, stamped: deps.ingested }).toEqual({
      stampedAfterFirst: [],
      stamped: ["re-cinq/lore"],
    });
  });

  it("does not stamp the repo when the delta is refused as stale", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, [
      [/SELECT commit_sha/, [{ commit_sha: SHA_B }]],
    ]);

    await post(server, {
      kind: "specs",
      commit: SHA_B,
      base_commit: SHA_A,
      files: [{ path: "specs/x/spec.md", content: "# X\n" }],
    });

    expect(deps.ingested).toEqual([]);
  });

  it("rejects an unknown kind and a malformed commit as 400s", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps);
    const statuses = [
      (
        await post(server, {
          kind: "everything",
          commit: SHA_B,
          base_commit: null,
        })
      ).statusCode,
      (
        await post(server, {
          kind: "specs",
          commit: "not-a-sha",
          base_commit: null,
        })
      ).statusCode,
    ];

    expect({ statuses, calls: deps.calls }).toEqual({
      statuses: [400, 400],
      calls: [],
    });
  });

  it("reports the pointer unrecorded when the state table has not been migrated", async () => {
    const deps = fakeDeps();
    const pool = {
      query: async (sql: string) =>
        /ingest_state/.test(sql)
          ? Promise.reject(
              Object.assign(new Error("no such table"), { code: "42P01" }),
            )
          : { rows: [] },
    } as never;
    const server = Hapi.server();

    server.auth.scheme("stub", () => ({
      authenticate: (_request, h) => h.authenticated({ credentials: {} }),
    }));
    server.auth.strategy("bearer-scope", "stub");
    server.auth.default("bearer-scope");
    server.route(ingestDeltaRoute(() => pool, deps));

    const res = await post(server, {
      kind: "specs",
      commit: SHA_B,
      base_commit: null,
      files: [{ path: "specs/x/spec.md", content: "x" }],
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.payload)).toMatchObject({ state: "unrecorded" });
    expect(deps.calls).toEqual([
      ["projectSpec", "re-cinq/lore", "specs/x/spec.md", "x"],
    ]);
  });

  it("a non-migration error reading the stored commit surfaces as a 500", async () => {
    const deps = fakeDeps();
    const pool = {
      query: async (sql: string) =>
        /SELECT commit_sha/.test(sql)
          ? Promise.reject(new Error("connection reset"))
          : { rows: [] },
    } as never;
    const server = Hapi.server();

    server.auth.scheme("stub", () => ({
      authenticate: (_request, h) => h.authenticated({ credentials: {} }),
    }));
    server.auth.strategy("bearer-scope", "stub");
    server.auth.default("bearer-scope");
    server.route(ingestDeltaRoute(() => pool, deps));

    const res = await post(server, {
      kind: "specs",
      commit: SHA_B,
      base_commit: null,
      files: [{ path: "specs/x/spec.md", content: "x" }],
    });

    expect(res.statusCode).toBe(500);
  });

  it("a non-migration error advancing the commit surfaces as a 500", async () => {
    const deps = fakeDeps();
    const pool = {
      query: async (sql: string) =>
        /INSERT INTO pipeline\.ingest_state/.test(sql)
          ? Promise.reject(new Error("connection reset"))
          : { rows: [{ commit_sha: SHA_A }] },
    } as never;
    const server = Hapi.server();

    server.auth.scheme("stub", () => ({
      authenticate: (_request, h) => h.authenticated({ credentials: {} }),
    }));
    server.auth.strategy("bearer-scope", "stub");
    server.auth.default("bearer-scope");
    server.route(ingestDeltaRoute(() => pool, deps));

    const res = await post(server, {
      kind: "specs",
      commit: SHA_B,
      base_commit: SHA_A,
      files: [{ path: "specs/x/spec.md", content: "x" }],
    });

    expect(res.statusCode).toBe(500);
  });

  it("a projection failure surfaces as a 500 and leaves the state unadvanced", async () => {
    const deps = fakeDeps();

    deps.projectSpec = vi.fn().mockRejectedValue(new Error("dgraph down"));
    const issued: Issued[] = [];
    const server = await serverWith(deps, casAdvances, issued);
    const res = await post(server, {
      kind: "specs",
      commit: SHA_B,
      base_commit: SHA_A,
      files: [{ path: "specs/x/spec.md", content: "x" }],
    });

    expect(res.statusCode).toBe(500);
    expect(
      issued.some((q) => /INSERT INTO pipeline\.ingest_state/.test(q.sql)),
    ).toBe(false);
  });

  it("counts only the files the projector reports as projected", async () => {
    const deps = fakeDeps();

    deps.projectSpec = vi
      .fn()
      .mockResolvedValueOnce({ projected: true })
      .mockResolvedValueOnce({ projected: false });
    const server = await serverWith(deps, casFirstIngest);
    const res = await post(server, {
      kind: "specs",
      commit: SHA_B,
      base_commit: null,
      files: [
        { path: "specs/a/spec.md", content: "a" },
        { path: "specs/b/spec.md", content: "b" },
      ],
    });

    expect(deps.projectSpec).toHaveBeenCalledTimes(2);
    expect(JSON.parse(res.payload)).toMatchObject({ projected: 1 });
  });
});

describe("POST /api/repos/{owner}/{repo}/ingest with a full test-report delta", () => {
  const fullReport = (extra: Record<string, unknown>) => ({
    kind: "test-report",
    commit: SHA_B,
    base_commit: null,
    report: { tests: [], results: [] },
    ...extra,
  });
  const pruned = (deps: FakeDeps) =>
    deps.calls.filter(([name]) => name === "pruneTests");

  it("prunes src/gone.test.ts when the graph holds it and present does not", async () => {
    const deps = fakeDeps({
      tests: ["src/a.test.ts", "src/b.test.ts", "src/gone.test.ts"],
    });
    const server = await serverWith(deps, casFirstIngest);
    const res = await post(
      server,
      fullReport({ present: ["README.md", "src/a.test.ts", "src/b.test.ts"] }),
    );

    expect(pruned(deps)).toEqual([
      ["pruneTests", "re-cinq/lore", ["src/gone.test.ts"]],
    ]);
    expect(JSON.parse(res.payload)).toMatchObject({
      state: "advanced",
      pruned_test_files: 1,
    });
  });

  it("keeps src/gone.test.ts in the graph and fails CI's request when its part cannot be owed to Utopia, so CI's next send still owes its tombstone", async () => {
    const deps = fakeDeps({
      tests: ["src/a.test.ts", "src/gone.test.ts"],
    });
    const owed: unknown[] = [];

    deps.oweReportPart = async () => {
      throw new Error("Connection terminated");
    };
    const failed = await post(
      await serverWith(deps, casFirstIngest),
      fullReport({ present: ["src/a.test.ts"] }),
    );
    const prunedWhileFailing = pruned(deps).length;

    deps.oweReportPart = async (_repo, delta) => {
      owed.push(delta.deleted);
    };
    await post(
      await serverWith(deps, casFirstIngest),
      fullReport({ present: ["src/a.test.ts"] }),
    );

    expect({
      status: failed.statusCode,
      prunedWhileFailing,
      owed,
    }).toEqual({
      status: 500,
      prunedWhileFailing: 0,
      owed: [["src/gone.test.ts"]],
    });
  });

  it("tombstones src/gone.test.ts in the mirror when present leaves it out", async () => {
    const deps = fakeDeps({ tests: ["src/a.test.ts", "src/gone.test.ts"] });
    const server = await serverWith(deps, casFirstIngest);

    await post(
      server,
      fullReport({ present: ["src/a.test.ts", "src/b.test.ts"] }),
    );

    expect(deps.mirrored).toContainEqual([
      "unmirrorTests",
      "re-cinq/lore",
      ["src/gone.test.ts"],
    ]);
  });

  it("prunes src/gone.test.ts once when both deleted and present say it went away", async () => {
    const deps = fakeDeps({ tests: ["src/a.test.ts", "src/gone.test.ts"] });
    const server = await serverWith(deps, casFirstIngest);

    await post(
      server,
      fullReport({
        deleted: ["src/gone.test.ts"],
        present: ["src/a.test.ts", "src/b.test.ts"],
      }),
    );

    expect(pruned(deps)).toEqual([
      ["pruneTests", "re-cinq/lore", ["src/gone.test.ts"]],
    ]);
  });

  it("prunes nothing and still advances when 5 of the graph's 6 test files are missing from present", async () => {
    const deps = fakeDeps({
      tests: ["a", "b", "c", "d", "e", "f"].map((n) => `src/${n}.test.ts`),
    });
    const server = await serverWith(deps, casFirstIngest);
    const res = await post(server, fullReport({ present: ["src/a.test.ts"] }));

    expect(pruned(deps)).toEqual([]);
    expect(JSON.parse(res.payload)).toMatchObject({
      state: "advanced",
      pruned_test_files: 0,
    });
  });

  it("does not read the graph's test files when the delta carries no present", async () => {
    const deps = fakeDeps({ tests: ["src/a.test.ts"] });
    const server = await serverWith(deps, casFirstIngest);

    await post(server, fullReport({}));

    expect(deps.calls.map(([name]) => name)).not.toContain("listTests");
    expect(pruned(deps)).toEqual([]);
  });

  it("prunes nothing from main for a feat/x delta that carries present", async () => {
    const deps = fakeDeps({ tests: ["src/a.test.ts", "src/gone.test.ts"] });
    const server = await serverWith(deps, casFirstIngest);
    const res = await post(
      server,
      fullReport({
        report: { branch: "feat/x", tests: [], results: [] },
        present: ["src/a.test.ts"],
      }),
    );

    expect(pruned(deps)).toEqual([]);
    expect(JSON.parse(res.payload)).toMatchObject({ state: "branch" });
  });
});

describe("POST /api/repos/{owner}/{repo}/ingest with a forced or full doc delta", () => {
  const fullSpecs = (extra: Record<string, unknown>) => ({
    kind: "specs",
    commit: SHA_B,
    base_commit: null,
    files: [{ path: "specs/a/spec.md", content: "a" }],
    ...extra,
  });

  it("tells the projector to re-project when the delta is forced", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casFirstIngest);

    await post(server, fullSpecs({ force: true }));

    expect(deps.calls).toEqual([
      ["projectSpec", "re-cinq/lore", "specs/a/spec.md", "a", "forced"],
    ]);
  });

  it("hands the projector the delta's commit, where the files a spec's links cite are read", async () => {
    const commits: string[] = [];
    const deps = fakeDeps();

    deps.projectSpec = async (_repo, _path, _content, projection) => {
      commits.push(projection.commit);

      return { projected: true };
    };
    const server = await serverWith(deps, casFirstIngest);

    await post(server, fullSpecs({}));

    expect(commits).toEqual([SHA_B]);
  });

  it("prunes specs/gone/spec.md when the graph holds it and present does not", async () => {
    const deps = fakeDeps({
      specs: ["specs/a/spec.md", "specs/b/spec.md", "specs/gone/spec.md"],
    });
    const server = await serverWith(deps, casFirstIngest);
    const res = await post(
      server,
      fullSpecs({ present: ["specs/a/spec.md", "specs/b/spec.md"] }),
    );

    expect(deps.calls).toEqual([
      ["projectSpec", "re-cinq/lore", "specs/a/spec.md", "a"],
      ["deleteSpec", "re-cinq/lore", "specs/gone/spec.md"],
    ]);
    expect(JSON.parse(res.payload)).toMatchObject({ projected: 1, deleted: 1 });
  });

  it("prunes adrs/ADR-009.md through the adr prune when present omits it", async () => {
    const deps = fakeDeps({ adrs: ["adrs/ADR-001.md", "adrs/ADR-009.md"] });
    const server = await serverWith(deps, casFirstIngest);

    await post(server, {
      kind: "adrs",
      commit: SHA_B,
      base_commit: null,
      files: [],
      present: ["adrs/ADR-001.md"],
    });

    expect(deps.calls).toEqual([
      ["deleteAdr", "re-cinq/lore", "adrs/ADR-009.md"],
    ]);
  });

  it("prunes nothing when 5 of the graph's 6 specs are missing from present", async () => {
    const deps = fakeDeps({
      specs: ["a", "b", "c", "d", "e", "f"].map((n) => `specs/${n}/spec.md`),
    });
    const server = await serverWith(deps, casFirstIngest);
    const res = await post(server, fullSpecs({ present: ["specs/a/spec.md"] }));

    expect(deps.calls).toEqual([
      ["projectSpec", "re-cinq/lore", "specs/a/spec.md", "a"],
    ]);
    expect(JSON.parse(res.payload)).toMatchObject({
      state: "advanced",
      deleted: 0,
    });
  });

  it("prunes nothing when present is empty, forced or not", async () => {
    const deps = fakeDeps({ specs: ["specs/a/spec.md", "specs/b/spec.md"] });
    const server = await serverWith(deps, casFirstIngest);
    const res = await post(server, {
      kind: "specs",
      commit: SHA_B,
      base_commit: null,
      files: [],
      present: [],
      force: true,
    });

    expect(deps.calls).toEqual([]);
    expect(JSON.parse(res.payload)).toMatchObject({ deleted: 0 });
  });

  it("prunes 5 of the graph's 6 specs when the delta is forced", async () => {
    const deps = fakeDeps({
      specs: ["a", "b", "c", "d", "e", "f"].map((n) => `specs/${n}/spec.md`),
    });
    const server = await serverWith(deps, casFirstIngest);
    const res = await post(
      server,
      fullSpecs({ present: ["specs/a/spec.md"], force: true }),
    );

    expect(JSON.parse(res.payload)).toMatchObject({ deleted: 5 });
  });
});

describe("POST /api/repos/{owner}/{repo}/ingest from a branch", () => {
  const reportFor = (branch: string) => ({
    commit: SHA_B,
    branch,
    tests: [{ id: "a.test.ts::t", name: "t", file: "a.test.ts" }],
    results: [{ id: "a.test.ts::t", passed: true, covered: [] }],
  });
  const deltaFor = (branch: string) => ({
    kind: "test-report",
    commit: SHA_B,
    base_commit: SHA_A,
    report: reportFor(branch),
    deleted: ["gone.test.ts"],
  });

  it("projects nothing of a feat/x test-report delta and prunes none of main's test files", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);

    await post(server, deltaFor("feat/x"));

    expect(deps.calls).toEqual([]);
  });

  it("mirrors nothing for a feat/x test-report delta", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);

    await post(server, deltaFor("feat/x"));

    expect(deps.mirrored).toEqual([]);
  });

  it("does not stamp the repo as ingested for a feat/x delta", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);

    await post(server, deltaFor("feat/x"));

    expect(deps.ingested).toEqual([]);
  });

  it("leaves main's stored commit where it was and answers state branch for a feat/x delta", async () => {
    const issued: Issued[] = [];
    const server = await serverWith(fakeDeps(), casAdvances, issued);
    const res = await post(server, deltaFor("feat/x"));

    expect({
      state: JSON.parse(res.payload).state,
      advanced: issued.some((q) =>
        /INSERT INTO pipeline\.ingest_state/.test(q.sql),
      ),
    }).toEqual({ state: "branch", advanced: false });
  });

  it("ingests a main delta onto main when the default branch is main", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);

    await post(server, deltaFor("main"));

    expect(deps.calls).toEqual([
      ["ingestReport", "re-cinq/lore", reportFor("main")],
      ["pruneTests", "re-cinq/lore", ["gone.test.ts"]],
    ]);
  });
});

describe("POST /api/repos/{owner}/{repo}/ingest with no graph store configured", () => {
  const graphless = (graph: { tests?: string[] } = {}) => ({
    ...fakeDeps(graph),
    dgraph: () => null,
  });
  const mainReport = {
    commit: SHA_B,
    branch: "main",
    tests: [{ id: "a.test.ts::t", name: "t", file: "a.test.ts" }],
    results: [{ id: "a.test.ts::t", passed: true, covered: [] }],
  };
  const advancedTo = (issued: Issued[]) =>
    issued
      .filter((q) => /INSERT INTO pipeline\.ingest_state/.test(q.sql))
      .map((q) => q.params[2]);

  it("answers 200 for a specs delta, projects nothing and advances the state to the delta's commit", async () => {
    const deps = graphless();
    const issued: Issued[] = [];
    const res = await post(await serverWith(deps, casAdvances, issued), {
      kind: "specs",
      commit: SHA_B,
      base_commit: SHA_A,
      files: [{ path: "specs/x/spec.md", content: "# X\n" }],
    });

    expect({
      status: res.statusCode,
      body: JSON.parse(res.payload),
      graphWrites: deps.calls,
      advancedTo: advancedTo(issued),
    }).toEqual({
      status: 200,
      body: {
        kind: "specs",
        commit: SHA_B,
        state: "advanced",
        projected: 0,
        deleted: 0,
        test_chunks: 0,
        pruned_test_files: 0,
      },
      graphWrites: [],
      advancedTo: [SHA_B],
    });
  });

  it("refuses a stale base with a 409 naming the current commit, and mirrors, advances and stamps nothing, with no graph store", async () => {
    const deps = graphless();
    const issued: Issued[] = [];
    const stale: Array<[RegExp, unknown[]]> = [
      [/INSERT INTO pipeline\.ingest_state/, []],
      [/SELECT commit_sha/, [{ commit_sha: SHA_B }]],
    ];
    const res = await post(await serverWith(deps, stale, issued), {
      kind: "specs",
      commit: "c".repeat(40),
      base_commit: SHA_A,
      files: [{ path: "specs/x/spec.md", content: "# X\n" }],
      deleted: ["specs/old/spec.md"],
    });

    expect({
      status: res.statusCode,
      current: JSON.parse(res.payload).current,
      mirrored: deps.mirrored,
      advancedTo: advancedTo(issued),
      ingested: deps.ingested,
    }).toEqual({
      status: 409,
      current: SHA_B,
      mirrored: [],
      advancedTo: [],
      ingested: [],
    });
  });

  it("mirrors the changed spec at the delta's commit and unmirrors the deleted one with no graph store", async () => {
    const deps = graphless();

    await post(await serverWith(deps, casAdvances), {
      kind: "specs",
      commit: SHA_B,
      base_commit: SHA_A,
      files: [{ path: "specs/x/spec.md", content: "# X\n" }],
      deleted: ["specs/old/spec.md"],
    });

    expect(deps.mirrored).toEqual([
      [
        "mirrorDoc",
        "re-cinq/lore",
        {
          path: "specs/x/spec.md",
          content: "# X\n",
          kind: "spec",
          commit: SHA_B,
        },
      ],
      ["unmirrorDoc", "re-cinq/lore", "specs/old/spec.md"],
    ]);
  });

  it("mirrors src/runner.ts and tombstones src/old.ts for a code delta with no graph store", async () => {
    const deps = graphless();
    const files = [{ path: "src/runner.ts", content: "export {};" }];

    await post(await serverWith(deps, casAdvances), {
      kind: "code",
      commit: SHA_B,
      base_commit: SHA_A,
      files,
      deleted: ["src/old.ts"],
    });

    expect({ mirrored: deps.mirrored, graphWrites: deps.calls }).toEqual({
      mirrored: [
        ["mirrorCode", "re-cinq/lore", { files }],
        ["unmirrorCode", "re-cinq/lore", ["src/old.ts"]],
      ],
      graphWrites: [],
    });
  });

  it("saves a main test report to pipeline.test_reports, mirrors it at the delta's commit and advances the state with no graph store", async () => {
    const deps = graphless();
    const issued: Issued[] = [];
    const res = await post(await serverWith(deps, casAdvances, issued), {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report: mainReport,
    });

    expect({
      state: JSON.parse(res.payload).state,
      savedReport: issued.some((q) => /pipeline\.test_reports/.test(q.sql)),
      mirrored: deps.mirrored,
      advancedTo: advancedTo(issued),
    }).toEqual({
      state: "advanced",
      savedReport: true,
      mirrored: [
        [
          "mirrorReport",
          "re-cinq/lore",
          { report: mainReport, commit: SHA_B, arrivedAt: expect.any(Number) },
        ],
      ],
      advancedTo: [SHA_B],
    });
  });

  it("mirrors a main test report at the commit the report names when it differs from the delta's, with no graph store", async () => {
    const deps = graphless();
    const report = { ...mainReport, commit: "c".repeat(40) };

    await post(await serverWith(deps, casAdvances), {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report,
    });

    expect(deps.mirrored).toEqual([
      [
        "mirrorReport",
        "re-cinq/lore",
        { report, commit: "c".repeat(40), arrivedAt: expect.any(Number) },
      ],
    ]);
  });

  it("answers 200 to part 1 of 2 of a main test report once it is owed to Utopia, before any mirror of it ran", async () => {
    const deps = fakeDeps();
    const owed: unknown[] = [];

    deps.oweReportPart = async (repo, delta) => {
      owed.push([repo, delta.seq, delta.total]);
    };
    const res = await post(await serverWith(deps, casAdvances), {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      seq: 1,
      total: 2,
      report: mainReport,
    });

    expect({ status: res.statusCode, owed, mirrored: deps.mirrored }).toEqual({
      status: 200,
      owed: [["re-cinq/lore", 1, 2]],
      mirrored: [],
    });
  });

  it("keeps part 1 of 2 of a main test report under the upload run-7f3a CI sent it in", async () => {
    const deps = fakeDeps();
    const owed: unknown[] = [];

    deps.oweReportPart = async (_repo, delta) => {
      owed.push([delta.upload, delta.seq]);
    };
    await post(await serverWith(deps, casAdvances), {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      seq: 1,
      total: 2,
      upload: "run-7f3a",
      report: mainReport,
    });

    expect(owed).toEqual([["run-7f3a", 1]]);
  });

  it("refuses with a 400 a test report whose upload is no short id, and keeps no part of it", async () => {
    const deps = fakeDeps();
    const owed: unknown[] = [];

    deps.oweReportPart = async (_repo, delta) => {
      owed.push(delta);
    };
    const res = await post(await serverWith(deps, casAdvances), {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      upload: "run 7f3a; drop",
      report: mainReport,
    });

    expect({ status: res.statusCode, owed }).toEqual({ status: 400, owed: [] });
  });

  it("keeps an upload id of 64 characters and refuses one of 65 with a 400", async () => {
    const deps = fakeDeps();
    const owed: unknown[] = [];

    deps.oweReportPart = async (_repo, delta) => {
      owed.push(delta.upload?.length);
    };
    const server = await serverWith(deps, casAdvances);
    const send = (upload: string) =>
      post(server, {
        kind: "test-report",
        commit: SHA_B,
        base_commit: SHA_A,
        upload,
        report: mainReport,
      });
    const kept = (await send("a".repeat(64))).statusCode;
    const keptOwed = owed.splice(0);
    const refused = (await send("a".repeat(65))).statusCode;

    expect({ kept, keptOwed, refused, refusedOwed: owed }).toEqual({
      kept: 200,
      keptOwed: [64],
      refused: 400,
      refusedOwed: [],
    });
  });

  it("hands the mirror part 2 of 2 of a main test report sent in two parts, with no graph store", async () => {
    const deps = graphless();

    await post(await serverWith(deps, casAdvances), {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      seq: 2,
      total: 2,
      report: mainReport,
    });

    expect(deps.mirrored).toEqual([
      [
        "mirrorReport",
        "re-cinq/lore",
        {
          report: mainReport,
          commit: SHA_B,
          arrivedAt: expect.any(Number),
          part: { seq: 2, total: 2 },
        },
      ],
    ]);
  });

  it("refuses a test-report delta whose report is null with a 400, and saves, mirrors, advances and stamps nothing, with no graph store", async () => {
    const deps = graphless();
    const issued: Issued[] = [];
    const res = await post(await serverWith(deps, casAdvances, issued), {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report: null,
    });

    expect({
      status: res.statusCode,
      writes: issued.filter((q) => /INSERT/.test(q.sql)),
      mirrored: deps.mirrored,
      ingested: deps.ingested,
    }).toEqual({ status: 400, writes: [], mirrored: [], ingested: [] });
  });

  it("saves a feat/x report to pipeline.test_reports and answers branch with no graph store", async () => {
    const deps = graphless();
    const issued: Issued[] = [];
    const res = await post(await serverWith(deps, casAdvances, issued), {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report: { ...mainReport, branch: "feat/x" },
    });

    expect({
      status: res.statusCode,
      body: JSON.parse(res.payload),
      savedReport: issued.some((q) => /pipeline\.test_reports/.test(q.sql)),
    }).toEqual({
      status: 200,
      body: {
        kind: "test-report",
        commit: SHA_B,
        state: "branch",
        projected: 0,
        deleted: 0,
        test_chunks: 0,
        pruned_test_files: 0,
      },
      savedReport: true,
    });
  });

  it("stamps the repo as ingested once a delta advances the state with no graph store", async () => {
    const deps = graphless();

    await post(await serverWith(deps, casAdvances), {
      kind: "adrs",
      commit: SHA_B,
      base_commit: SHA_A,
      files: [],
    });

    expect(deps.ingested).toEqual(["re-cinq/lore"]);
  });
});

describe("POST /api/repos/{owner}/{repo}/ingest with a full delta and no graph store", () => {
  const LEDGER: Partial<Record<HeldKind, string[]>> = {
    spec: ["specs/gone/spec.md", "specs/kept/spec.md"],
    adr: ["adrs/ADR-001.md", "adrs/ADR-002.md"],
    code: ["src/gone.ts", "src/kept.ts"],
    test: ["gone.test.ts", "kept.test.ts"],
  };
  const onLedger = (
    held: Partial<Record<HeldKind, string[]>> | Error = LEDGER,
    pending: string[] = [],
    head: {
      commits?: string[] | Error;
      holds?: Record<string, string | Error>;
      backAfter?: Record<string, string>;
    } = {},
  ) => {
    const deps = fakeDeps();
    const answer = <T>(value: T | Error) =>
      value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
    const reads: string[] = [];
    const commits = head.commits ?? [SHA_B];
    let headReads = 0;
    const tombstoned = (path: string) =>
      deps.mirrored.some(
        ([name, , gone]) =>
          name.startsWith("unmirror") && [gone].flat().includes(path),
      );
    const textAt = (path: string) =>
      head.holds?.[path] ??
      (tombstoned(head.backAfter?.[path] ?? "") ? `# back ${path}\n` : null);

    return {
      ...deps,
      reads,
      dgraph: () => null,
      heldPaths: async (_repo: string, kind: HeldKind) => {
        reads.push(kind);

        return held instanceof Error
          ? Promise.reject(held)
          : (held[kind] ?? []);
      },
      pendingTestTombstones: async () => {
        reads.push("pending");

        return pending;
      },
      defaultBranchHead: () =>
        answer(
          commits instanceof Error
            ? commits
            : commits[Math.min(headReads++, commits.length - 1)],
        ),
      readAt: (_repo: string, path: string) => answer(textAt(path)),
    };
  };
  const full = (kind: string, extra: Record<string, unknown>) => ({
    kind,
    commit: SHA_B,
    base_commit: null,
    files: [],
    ...extra,
  });
  const warned = () =>
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const tombstoneThrows =
    (deps: ReturnType<typeof onLedger>): IngestDeltaDeps["unmirrorCode"] =>
    async (repo, paths) => {
      deps.mirrored.push(["unmirrorCode", repo, paths]);
      throw new Error("Utopia answered 503");
    };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("tombstones specs/gone/spec.md, which the ledger holds and neither present nor tracked names, and keeps specs/kept/spec.md", async () => {
    const deps = onLedger();

    await post(
      await serverWith(deps, casFirstIngest),
      full("specs", {
        present: ["specs/kept/spec.md"],
        tracked: ["README.md"],
      }),
    );

    expect({ mirrored: deps.mirrored, reads: deps.reads }).toEqual({
      mirrored: [["unmirrorDoc", "re-cinq/lore", "specs/gone/spec.md"]],
      reads: ["spec"],
    });
  });

  it("keeps specs/rescoped/spec.md, which the kind's selection no longer picks while git still tracks it", async () => {
    const deps = onLedger({
      spec: ["specs/kept/spec.md", "specs/rescoped/spec.md"],
    });

    await post(
      await serverWith(deps, casFirstIngest),
      full("specs", {
        present: ["specs/kept/spec.md"],
        tracked: ["specs/rescoped/spec.md"],
      }),
    );

    expect(deps.mirrored).toEqual([]);
  });

  it("tombstones adrs/ADR-002.md, which the ledger holds as an ADR and the tree no longer has", async () => {
    const deps = onLedger();

    await post(
      await serverWith(deps, casFirstIngest),
      full("adrs", {
        present: ["adrs/ADR-001.md"],
        tracked: ["adrs/ADR-001.md", "specs/gone/spec.md"],
      }),
    );

    expect(deps.mirrored).toEqual([
      ["unmirrorDoc", "re-cinq/lore", "adrs/ADR-002.md"],
    ]);
  });

  it("tombstones code:src/gone.ts through the code mirror and keeps src/kept.ts", async () => {
    const deps = onLedger();

    await post(
      await serverWith(deps, casFirstIngest),
      full("code", {
        present: ["src/kept.ts"],
        tracked: ["src/kept.ts", "src/kept.test.ts"],
      }),
    );

    expect(deps.mirrored).toEqual([
      ["unmirrorCode", "re-cinq/lore", ["src/gone.ts"]],
    ]);
  });

  it("tombstones gone.test.ts and retries the owed tombstone of owed.test.ts, but not of restored.test.ts, which the tree tracks again, counting neither as pruned by the route", async () => {
    const deps = onLedger(LEDGER, ["owed.test.ts", "restored.test.ts"]);
    const res = await post(
      await serverWith(deps, casFirstIngest),
      full("test-report", {
        report: { tests: [], results: [] },
        present: ["kept.test.ts", "restored.test.ts"],
        tracked: [],
      }),
    );

    expect({
      pruned: JSON.parse(res.payload).pruned_test_files,
      mirrored: deps.mirrored.filter(([name]) => name === "unmirrorTests"),
    }).toEqual({
      pruned: 0,
      mirrored: [
        ["unmirrorTests", "re-cinq/lore", ["gone.test.ts"]],
        ["unmirrorTests", "re-cinq/lore", ["owed.test.ts"]],
      ],
    });
  });

  it("counts gone.test.ts, which the delta deletes, as pruned, and owed.test.ts, whose tombstone the ledger owes, not", async () => {
    const deps = onLedger(LEDGER, ["owed.test.ts"]);
    const res = await post(
      await serverWith(deps, casFirstIngest),
      full("test-report", {
        report: { tests: [], results: [] },
        deleted: ["gone.test.ts"],
        present: ["kept.test.ts"],
        tracked: [],
      }),
    );

    expect(JSON.parse(res.payload).pruned_test_files).toBe(1);
  });

  it("keeps the tree of kept.test.ts with the owed last part of a full test report at the head, and reads no ledger while CI waits", async () => {
    const deps = onLedger(LEDGER, ["owed.test.ts"]);
    const owed: unknown[] = [];

    deps.oweReportPart = async (_repo, delta) => {
      owed.push(delta.tree);
    };
    await post(
      await serverWith(deps, casFirstIngest),
      full("test-report", {
        report: { tests: [], results: [] },
        present: ["kept.test.ts"],
        tracked: ["README.md"],
      }),
    );

    expect({ owed, reads: deps.reads }).toEqual({
      owed: [["kept.test.ts", "README.md"]],
      reads: [],
    });
  });

  it("keeps no tree with the owed last part of a full test report whose commit is not the default branch's head", async () => {
    const deps = onLedger(LEDGER, ["owed.test.ts"]);
    const owed: unknown[] = [];

    warned();
    deps.oweReportPart = async (_repo, delta) => {
      owed.push(delta.tree);
    };
    await post(
      await serverWith(deps, casFirstIngest),
      full("test-report", {
        commit: SHA_A,
        report: { tests: [], results: [] },
        present: ["kept.test.ts"],
        tracked: ["README.md"],
      }),
    );

    expect(owed).toEqual([undefined]);
  });

  it("prunes nothing and logs why when the delta's commit is not the default branch's head, as when an older job is re-run", async () => {
    const deps = onLedger();
    const warning = warned();
    const tree = ["specs/kept/spec.md"];
    const res = await post(
      await serverWith(deps, casFirstIngest),
      full("specs", { commit: SHA_A, present: tree, tracked: [] }),
    );

    expect({
      state: JSON.parse(res.payload).state,
      mirrored: deps.mirrored,
      warned: warning.mock.calls.map(([line]) => line),
    }).toEqual({
      state: "advanced",
      mirrored: [],
      warned: [
        "[ingest-delta] specs re-cinq/lore: aaaaaaaaa is not the default branch's head bbbbbbbbb; pruning nothing beyond deleted",
      ],
    });
  });

  it("keeps specs/gone/spec.md, which the head holds again, and specs/flaky/spec.md, whose read at the head fails, and tombstones specs/old/spec.md", async () => {
    const deps = onLedger(
      {
        spec: [
          "specs/flaky/spec.md",
          "specs/gone/spec.md",
          "specs/kept/spec.md",
          "specs/old/spec.md",
          "specs/x/spec.md",
          "specs/y/spec.md",
        ],
      },
      [],
      {
        holds: {
          "specs/gone/spec.md": "# Gone\n",
          "specs/flaky/spec.md": new Error("GitHub answered 502"),
        },
      },
    );
    const warning = warned();
    const tree = ["specs/kept/spec.md", "specs/x/spec.md", "specs/y/spec.md"];

    await post(
      await serverWith(deps, casFirstIngest),
      full("specs", { present: tree, tracked: [] }),
    );

    expect({
      mirrored: deps.mirrored,
      warned: warning.mock.calls.map(([line]) => line),
    }).toEqual({
      mirrored: [["unmirrorDoc", "re-cinq/lore", "specs/old/spec.md"]],
      warned: [
        "[ingest-delta] re-cinq/lore: keeping specs/flaky/spec.md: it was not read at the default branch's head: GitHub answered 502",
        "[ingest-delta] re-cinq/lore: keeping specs/gone/spec.md: the default branch holds it at bbbbbbbbb",
      ],
    });
  });

  it("keeps specs/b/spec.md, which a push restores after specs/a/spec.md was tombstoned, as each path is read at the head right before its own tombstone", async () => {
    const deps = onLedger(
      {
        spec: [
          "specs/a/spec.md",
          "specs/b/spec.md",
          "specs/k/spec.md",
          "specs/l/spec.md",
        ],
      },
      [],
      { backAfter: { "specs/b/spec.md": "specs/a/spec.md" } },
    );
    const tree = ["specs/k/spec.md", "specs/l/spec.md"];

    warned();
    await post(
      await serverWith(deps, casFirstIngest),
      full("specs", { present: tree, tracked: [] }),
    );

    expect(deps.mirrored).toEqual([
      ["unmirrorDoc", "re-cinq/lore", "specs/a/spec.md"],
    ]);
  });

  it("mirrors specs/gone/spec.md again at the head when a push restores it right after its tombstone", async () => {
    const deps = onLedger(LEDGER, [], {
      backAfter: { "specs/gone/spec.md": "specs/gone/spec.md" },
    });

    warned();
    await post(
      await serverWith(deps, casFirstIngest),
      full("specs", { present: ["specs/kept/spec.md"], tracked: [] }),
    );

    expect(deps.mirrored).toEqual([
      ["unmirrorDoc", "re-cinq/lore", "specs/gone/spec.md"],
      [
        "mirrorDoc",
        "re-cinq/lore",
        {
          path: "specs/gone/spec.md",
          content: "# back specs/gone/spec.md\n",
          kind: "spec",
          commit: SHA_B,
        },
      ],
    ]);
  });

  it("mirrors code:src/gone.ts again from its text at the head when a push restores it right after its tombstone", async () => {
    const deps = onLedger(LEDGER, [], {
      backAfter: { "src/gone.ts": "src/gone.ts" },
    });

    warned();
    await post(
      await serverWith(deps, casFirstIngest),
      full("code", { present: ["src/kept.ts"], tracked: [] }),
    );

    expect(deps.mirrored).toEqual([
      ["unmirrorCode", "re-cinq/lore", ["src/gone.ts"]],
      [
        "mirrorCode",
        "re-cinq/lore",
        { files: [{ path: "src/gone.ts", content: "# back src/gone.ts\n" }] },
      ],
    ]);
  });

  it("mirrors code:src/gone.ts again from its text at the head when its tombstone throws after a push restored it, and still counts the failed tombstone", async () => {
    const deps = onLedger(LEDGER, [], {
      backAfter: { "src/gone.ts": "src/gone.ts" },
    });
    const failed = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    warned();
    await post(
      await serverWith(
        { ...deps, unmirrorCode: tombstoneThrows(deps) },
        casFirstIngest,
      ),
      full("code", { present: ["src/kept.ts"], tracked: [] }),
    );

    expect({
      mirrored: deps.mirrored,
      failed: failed.mock.calls.map(([line]) => line),
    }).toEqual({
      mirrored: [
        ["unmirrorCode", "re-cinq/lore", ["src/gone.ts"]],
        [
          "mirrorCode",
          "re-cinq/lore",
          { files: [{ path: "src/gone.ts", content: "# back src/gone.ts\n" }] },
        ],
      ],
      failed: ["[utopia-mirror] re-cinq/lore src/gone.ts: Utopia answered 503"],
    });
  });

  it("leaves gone.test.ts, back at the head right after its tombstone, to the next default-branch test report and logs it", async () => {
    const deps = onLedger(LEDGER, [], {
      backAfter: { "gone.test.ts": "gone.test.ts" },
    });
    const warning = warned();

    await post(
      await serverWith(deps, casFirstIngest),
      full("test-report", { present: ["kept.test.ts"], tracked: [] }),
    );

    expect({
      mirrored: deps.mirrored,
      warned: warning.mock.calls.map(([line]) => line),
    }).toEqual({
      mirrored: [["unmirrorTests", "re-cinq/lore", ["gone.test.ts"]]],
      warned: [
        "[ingest-delta] re-cinq/lore: gone.test.ts is back at bbbbbbbbb after its tombstone; the next default-branch test report that runs it pushes it again",
      ],
    });
  });

  it("does not mirror specs/gone/spec.md again when the head moved on after its text was read, as the newer head's ingest mirrors it", async () => {
    const deps = onLedger(LEDGER, [], {
      commits: [SHA_B, SHA_B, SHA_B, "c".repeat(40)],
      backAfter: { "specs/gone/spec.md": "specs/gone/spec.md" },
    });
    const warning = warned();

    await post(
      await serverWith(deps, casFirstIngest),
      full("specs", { present: ["specs/kept/spec.md"], tracked: [] }),
    );

    expect({
      mirrored: deps.mirrored,
      warned: warning.mock.calls.map(([line]) => line),
    }).toEqual({
      mirrored: [["unmirrorDoc", "re-cinq/lore", "specs/gone/spec.md"]],
      warned: [
        "[ingest-delta] re-cinq/lore: specs/gone/spec.md is back, but the default branch moved on from bbbbbbbbb, whose ingest mirrors it",
      ],
    });
  });

  it("prunes nothing and still advances when the default branch's head cannot be read", async () => {
    const deps = onLedger(LEDGER, [], {
      commits: new Error("GitHub answered 503"),
    });
    const warning = warned();
    const tree = ["specs/kept/spec.md"];
    const res = await post(
      await serverWith(deps, casFirstIngest),
      full("specs", { present: tree, tracked: [] }),
    );

    expect({
      state: JSON.parse(res.payload).state,
      mirrored: deps.mirrored,
      warned: warning.mock.calls.map(([line]) => line),
    }).toEqual({
      state: "advanced",
      mirrored: [],
      warned: [
        "[ingest-delta] specs re-cinq/lore: the default branch's head was not read; pruning nothing beyond deleted: GitHub answered 503",
      ],
    });
  });

  it("tombstones specs/gone/spec.md once when deleted names it too", async () => {
    const deps = onLedger();

    await post(
      await serverWith(deps, casFirstIngest),
      full("specs", {
        deleted: ["specs/gone/spec.md"],
        present: ["specs/kept/spec.md"],
        tracked: ["specs/kept/spec.md"],
      }),
    );

    expect(deps.mirrored).toEqual([
      ["unmirrorDoc", "re-cinq/lore", "specs/gone/spec.md"],
    ]);
  });

  it("tombstones only the deleted gone.test.ts, reads no ledger and logs why when a full test report carries no tracked list", async () => {
    const deps = onLedger();
    const warning = warned();

    await post(
      await serverWith(deps, casFirstIngest),
      full("test-report", {
        report: { tests: [], results: [] },
        deleted: ["gone.test.ts"],
        present: ["kept.test.ts"],
      }),
    );

    expect({
      mirrored: deps.mirrored.filter(([name]) => name === "unmirrorTests"),
      reads: deps.reads,
      warned: warning.mock.calls.map(([line]) => line),
    }).toEqual({
      mirrored: [["unmirrorTests", "re-cinq/lore", ["gone.test.ts"]]],
      reads: [],
      warned: [
        "[ingest-delta] test-report re-cinq/lore: the full delta carries no tracked list (a runner from before it was sent); pruning nothing beyond deleted",
      ],
    });
  });

  it("prunes nothing and reads no ledger when present is empty, a chunk is not the last, or a diffed delta carries neither list", async () => {
    const deps = onLedger();

    warned();
    const server = await serverWith(deps, casFirstIngest);

    await post(server, full("specs", { tracked: ["specs/kept/spec.md"] }));
    await post(
      server,
      full("specs", {
        seq: 1,
        total: 2,
        present: ["specs/kept/spec.md"],
        tracked: ["specs/kept/spec.md"],
      }),
    );
    await post(server, full("code", {}));

    expect({ mirrored: deps.mirrored, reads: deps.reads }).toEqual({
      mirrored: [],
      reads: [],
    });
  });

  it("prunes nothing and still advances when 5 of the 6 specs the ledger holds are missing from the tree", async () => {
    const deps = onLedger({
      spec: ["a", "b", "c", "d", "e", "f"].map((n) => `specs/${n}/spec.md`),
    });
    const warning = warned();
    const tree = ["specs/a/spec.md"];
    const res = await post(
      await serverWith(deps, casFirstIngest),
      full("specs", { present: tree, tracked: tree }),
    );

    expect({
      state: JSON.parse(res.payload).state,
      mirrored: deps.mirrored,
      warned: warning.mock.calls.map(([line]) => line),
    }).toEqual({
      state: "advanced",
      mirrored: [],
      warned: [
        "[ingest-delta] specs re-cinq/lore: refusing to prune 5 of the 6 paths Utopia holds that the posted tree leaves out",
      ],
    });
  });

  it("tombstones 5 of the 6 specs the ledger holds when the delta is forced, but no test file past the fuse", async () => {
    const six = ["a", "b", "c", "d", "e", "f"];
    const deps = onLedger({
      spec: six.map((n) => `specs/${n}/spec.md`),
      test: six.map((n) => `${n}.test.ts`),
    });
    const server = await serverWith(deps, casFirstIngest);

    warned();
    await post(
      server,
      full("specs", {
        force: true,
        present: ["specs/a/spec.md"],
        tracked: ["specs/a/spec.md", "a.test.ts"],
      }),
    );
    await post(
      server,
      full("test-report", {
        force: true,
        report: { tests: [], results: [] },
        present: ["a.test.ts"],
        tracked: ["specs/a/spec.md", "a.test.ts"],
      }),
    );

    expect(
      deps.mirrored
        .filter(([name]) => name !== "mirrorReport")
        .map(([name, , path]) => [name, path]),
    ).toEqual(six.slice(1).map((n) => ["unmirrorDoc", `specs/${n}/spec.md`]));
  });

  it("prunes nothing, logs the failure and still advances when the ledger cannot be read", async () => {
    const deps = onLedger(new Error("connection refused"));
    const failure = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const tree = ["specs/kept/spec.md"];
    const res = await post(
      await serverWith(deps, casFirstIngest),
      full("specs", { present: tree, tracked: tree }),
    );

    expect({
      state: JSON.parse(res.payload).state,
      mirrored: deps.mirrored,
      logged: failure.mock.calls.map(([line]) => line),
    }).toEqual({
      state: "advanced",
      mirrored: [],
      logged: [
        "[ingest-delta] specs re-cinq/lore: what Utopia holds was not read from the ledger; pruning nothing beyond deleted: connection refused",
      ],
    });
  });

  it("reads no ledger for a feat/x test report that carries present and tracked", async () => {
    const deps = onLedger();
    const res = await post(
      await serverWith(deps, casFirstIngest),
      full("test-report", {
        report: { branch: "feat/x", tests: [], results: [] },
        present: ["kept.test.ts"],
        tracked: ["kept.test.ts"],
      }),
    );

    expect({ state: JSON.parse(res.payload).state, reads: deps.reads }).toEqual(
      { state: "branch", reads: [] },
    );
  });

  it("reads no ledger on a deployment with a graph store, whose graph prune still removes a spec present leaves out", async () => {
    const deps = fakeDeps({
      specs: ["specs/kept/spec.md", "specs/rescoped/spec.md"],
    });

    await post(
      await serverWith(deps, casFirstIngest),
      full("specs", {
        present: ["specs/kept/spec.md"],
        tracked: ["specs/kept/spec.md", "specs/rescoped/spec.md"],
      }),
    );

    expect(
      deps.calls.filter(([name]) => /^(heldPaths|deleteSpec)$/.test(name)),
    ).toEqual([["deleteSpec", "re-cinq/lore", "specs/rescoped/spec.md"]]);
  });

  it("refuses a tracked path outside the repository root as a 400 and prunes nothing", async () => {
    const deps = onLedger();
    const server = await serverWith(deps, casFirstIngest);
    const answers = await Promise.all(
      ["../escape.ts", "/etc/passwd", "src/../../x.ts"].map(
        async (path) =>
          (
            await post(
              server,
              full("specs", {
                present: ["specs/kept/spec.md"],
                tracked: [path],
              }),
            )
          ).statusCode,
      ),
    );

    expect({ answers, reads: deps.reads }).toEqual({
      answers: [400, 400, 400],
      reads: [],
    });
  });
});

describe("POST /api/repos/{owner}/{repo}/ingest body size", () => {
  it("accepts a test-report delta of one test file over 1 MiB", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);
    const covered = Array.from({ length: 40_000 }, (_, i) => ({
      file: `apps/lore-api/src/routes/file-${i % 250}.ts`,
      startLine: i,
      endLine: i + 1,
    }));
    const res = await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report: {
        commit: SHA_B,
        tests: [{ id: "a.test.ts::t", name: "t", file: "a.test.ts" }],
        results: [{ id: "a.test.ts::t", passed: true, covered }],
      },
    });

    expect(res.statusCode).toBe(200);
  });
});

describe("POST /api/repos/{owner}/{repo}/ingest spec_trace_ingest audit on refusals and failures", () => {
  const report = (branch: string) => ({
    commit: SHA_B,
    branch,
    tests: [{ id: "a.test.ts::t", name: "t", file: "a.test.ts" }],
    results: [{ id: "a.test.ts::t", passed: true, covered: [] }],
  });

  it("audits nothing for a test-report delta refused as stale with a 409", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, [
      [/INSERT INTO pipeline\.ingest_state/, []],
      [/SELECT commit_sha/, [{ commit_sha: "c".repeat(40) }]],
    ]);
    const res = await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report: report("main"),
    });

    expect(res.statusCode).toBe(409);
    expect(deps.audited).toEqual([]);
  });

  it("audits nothing for a feat/x test-report delta", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);
    const res = await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report: report("feat/x"),
    });

    expect(res.statusCode).toBe(200);
    expect(deps.audited).toEqual([]);
  });

  it("audits nothing for a deletion-only test-report delta with no report", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);
    const res = await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      deleted: ["gone.test.ts"],
    });

    expect(res.statusCode).toBe(200);
    expect(deps.audited).toEqual([]);
  });

  it("audits nothing for a test-report delta whose report is null, refused with a 400", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);
    const res = await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report: null,
    });

    expect(res.statusCode).toBe(400);
    expect(deps.audited).toEqual([]);
  });

  it("audits nothing and answers 500 when the report ingester throws", async () => {
    const deps = fakeDeps();

    deps.ingestReport = vi.fn().mockRejectedValue(new Error("dgraph down"));
    const server = await serverWith(deps, casAdvances);
    const res = await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report: report("main"),
    });

    expect(res.statusCode).toBe(500);
    expect(deps.audited).toEqual([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("audits nothing when the stored commit moves during projection and settle answers 409", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, [
      [/INSERT INTO pipeline\.ingest_state/, []],
      [/SELECT commit_sha/, [{ commit_sha: SHA_A }]],
    ]);
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report: report("main"),
    });

    expect(res.statusCode).toBe(409);
    expect(deps.audited).toEqual([]);
    expect(specTraceLines(logged.mock.calls)).toEqual([]);
  });

  it("audits nothing and answers 500 when pruning deleted test files throws", async () => {
    const deps = fakeDeps();

    deps.pruneTests = vi
      .fn()
      .mockRejectedValue(new Error("dgraph prune failed"));
    const server = await serverWith(deps, casAdvances);
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      deleted: ["gone.test.ts"],
      report: report("main"),
    });

    expect(res.statusCode).toBe(500);
    expect(deps.audited).toEqual([]);
    expect(specTraceLines(logged.mock.calls)).toEqual([]);
  });

  it("logs the failure and still answers 200 when the spec_trace_ingest audit write fails", async () => {
    const deps = fakeDeps();
    const auditError = new Error("audit db down");

    deps.audit = vi.fn().mockRejectedValue(auditError);
    const server = await serverWith(deps, casAdvances);
    const loggedError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const res = await post(server, {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report: report("main"),
    });

    expect(loggedError).toHaveBeenCalledWith(
      "spec-trace ingest: audit write failed for re-cinq/lore",
      auditError,
    );
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.payload)).toMatchObject({
      state: "advanced",
      test_chunks: 2,
    });
  });
});

describe("POST /api/repos/{owner}/{repo}/ingest spec_trace_ingest audit on chunked uploads", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs and audits each chunk of a chunked test-report upload, including the one that leaves the state pending", async () => {
    const deps = fakeDeps();
    const server = await serverWith(deps, casAdvances);
    const chunk = (seq: number) => ({
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      seq,
      total: 2,
      report: { commit: SHA_B, tests: [], results: [] },
    });
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const first = await post(server, chunk(1));
    const auditedAfterFirst = [...deps.audited];

    await post(server, chunk(2));

    const expectedLine = [
      "spec-trace ingest: repo=re-cinq/lore commit=bbbbbbbbb testChunks=2 validatedBy=1 violated=0 coverageNodes=1 coversEdges=1",
    ];

    expect(specTraceLines(logged.mock.calls)).toEqual([
      expectedLine,
      expectedLine,
    ]);
    expect(JSON.parse(first.payload)).toMatchObject({
      state: "pending-chunks",
    });
    const expectedAudit = {
      event_type: "spec_trace_ingest",
      repo: "re-cinq/lore",
      payload: {
        commit: SHA_B,
        kind: "test-report",
        testChunks: 2,
        validatedBy: 1,
        violated: 0,
        coverageNodes: 1,
        coversEdges: 1,
      },
    };

    expect({ auditedAfterFirst, audited: deps.audited }).toEqual({
      auditedAfterFirst: [expectedAudit],
      audited: [expectedAudit, expectedAudit],
    });
  });
});

function specTraceLines(calls: unknown[][]): unknown[][] {
  return calls.filter(([line]) => String(line).startsWith("spec-trace ingest"));
}

const NULL_RESULTS_TESTS = [
  { id: "a.test.ts::t", name: "t", file: "a.test.ts" },
];

const LISTED_NO_RESULTS = {
  status: 200,
  projected: [
    [
      "ingestReport",
      "re-cinq/lore",
      { tests: NULL_RESULTS_TESTS, results: [] },
    ],
  ],
  mirrored: [
    {
      report: { tests: NULL_RESULTS_TESTS, results: [] },
      commit: SHA_B,
      arrivedAt: expect.any(Number),
    },
  ],
};

async function projectedAndMirroredFor(results: { results?: null }) {
  const deps = fakeDeps();
  const server = await serverWith(deps, casAdvances);

  const res = await post(server, {
    kind: "test-report",
    commit: SHA_B,
    base_commit: SHA_A,
    report: { tests: NULL_RESULTS_TESTS, ...results },
  });

  return {
    status: res.statusCode,
    projected: deps.calls.filter(([name]) => name === "ingestReport"),
    mirrored: deps.mirrored.map(([, , mirrored]) => mirrored),
  };
}
