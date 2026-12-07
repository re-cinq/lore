import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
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
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import {
  MIRRORED_STATEMENT,
  answerMirrorRecords,
  startMirror,
  type MirroredCoverage,
  type MirrorServer,
} from "./impact-store.fixtures.js";

const originalEnv = { ...process.env };

let pool = makePool();
let mirror: MirrorServer;

beforeAll(async () => {
  mirror = await startMirror();
});

afterAll(() => mirror.close());

const useMirror = (coverage?: MirroredCoverage) => {
  process.env.UTOPIA_API_URL = mirror.url;
  process.env.UTOPIA_TOKEN = "utp_test";
  answerMirrorRecords(pool, coverage);
};

const impact = (body: unknown, headers: Record<string, string>) =>
  buildServer(() => pool as any).inject({
    method: "POST",
    url: "/api/repos/o/r/impact",
    headers,
    payload: JSON.stringify(body),
  });

describe("POST /api/repos/:owner/:repo/impact", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    pool = makePool();
    mirror.asked.length = 0;
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    delete process.env.LORE_DGRAPH_HTTP;
    delete process.env.LORE_TRACE_BACKEND;
    delete process.env.UTOPIA_API_URL;
    delete process.env.UTOPIA_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("returns 200 status unavailable with empty annotations when Dgraph is not configured", async () => {
    const res = await impact(
      { commit: "abc123", files: [{ path: "src/a.ts", ranges: [[1, 5]] }] },
      AUTH,
    );

    expect(res.statusCode).toBe(200);
    expect(res.result).toMatchObject({
      status: "unavailable",
      statements: [],
      orphaned: [],
      annotations: [],
    });
  });

  it("reads specs/a/spec.md through the Utopia reader under LORE_TRACE_BACKEND=utopia and names its statement for a change to src/a.ts", async () => {
    process.env.LORE_TRACE_BACKEND = "utopia";
    useMirror();

    const res = await impact(
      { protocol: 2, files: [{ path: "src/a.ts", ranges: [[1, 5]] }] },
      AUTH,
    );

    expect({
      result: res.result,
      asked: mirror.asked,
    }).toMatchObject({
      result: {
        status: "ok",
        statements: [
          { statementText: expect.stringContaining(MIRRORED_STATEMENT) },
        ],
      },
      asked: [expect.stringContaining("external_id=doc%3Aspecs%2Fa%2Fspec.md")],
    });
  });

  it("skips the line-precise lookup but keeps the link findings when the graphCommit the client sent is not the mirror's coverage commit", async () => {
    process.env.LORE_TRACE_BACKEND = "utopia";
    useMirror({
      commit: "b".repeat(40),
      at: new Date("2026-11-20T10:00:00Z"),
    });

    const res = await impact(
      {
        protocol: 2,
        graphCommit: "a".repeat(40),
        files: [{ path: "src/a.ts", ranges: [[1, 5]], aligned: true }],
      },
      AUTH,
    );

    expect(res.result).toMatchObject({
      statements: [{ evidence: "file-link" }],
      skipped: [{ path: "src/a.ts", reason: "baseline-moved" }],
    });
  });

  it("skips the line-precise lookup for src/a.ts with reason code-moved when the mirror pushed its code after the coverage commit", async () => {
    process.env.LORE_TRACE_BACKEND = "utopia";
    useMirror({
      commit: "b".repeat(40),
      at: new Date("2026-11-20T10:00:00Z"),
      moved: ["src/a.ts"],
    });

    const res = await impact(
      {
        protocol: 2,
        graphCommit: "b".repeat(40),
        files: [{ path: "src/a.ts", ranges: [[1, 5]], aligned: true }],
      },
      AUTH,
    );

    expect(res.result).toMatchObject({
      statements: [{ evidence: "file-link" }],
      skipped: [{ path: "src/a.ts", reason: "code-moved" }],
    });
  });

  it("logs one debug line with the repo, the backend and the time the report took under LORE_TRACE_BACKEND=utopia", async () => {
    process.env.LORE_TRACE_BACKEND = "utopia";
    useMirror();
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

    await impact(
      { protocol: 2, files: [{ path: "src/a.ts", ranges: [[1, 5]] }] },
      AUTH,
    );

    expect(debug.mock.calls.map(([line]) => line)).toEqual([
      expect.stringMatching(
        /^\[impact\] o\/r under utopia: 1 file\(s\), 0 doc\(s\), 1 statement\(s\) in \d+ms$/,
      ),
    ]);
  });

  it("reads Utopia and logs the line under utopia for o/r, whose settings name knowledge_layer utopia, though LORE_TRACE_BACKEND is unset", async () => {
    useMirror();
    const records = pool.query.getMockImplementation();

    pool.query.mockImplementation(async (sql: string, params?: unknown[]) =>
      sql.includes("knowledge_layer")
        ? { rows: [{ layer: "utopia" }] }
        : records!(sql, params),
    );
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

    const res = await impact(
      { protocol: 2, files: [{ path: "src/a.ts", ranges: [[1, 5]] }] },
      AUTH,
    );

    expect({
      status: (res.result as { status: string }).status,
      lines: debug.mock.calls.map(([line]) => line),
    }).toEqual({
      status: "ok",
      lines: [
        expect.stringMatching(
          /^\[impact\] o\/r under utopia: 1 file\(s\), 0 doc\(s\), 1 statement\(s\) in \d+ms$/,
        ),
      ],
    });
  });

  it("answers unavailable, not Utopia's answer, when o/r's settings cannot be read, though LORE_TRACE_BACKEND=utopia could answer", async () => {
    process.env.LORE_TRACE_BACKEND = "utopia";
    useMirror();
    const records = pool.query.getMockImplementation();

    pool.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      enforceTrue(!sql.includes("knowledge_layer"), Error, "connection reset");

      return records!(sql, params);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await impact(
      { protocol: 2, files: [{ path: "src/a.ts", ranges: [[1, 5]] }] },
      AUTH,
    );

    expect(res.result).toMatchObject({ status: "unavailable", statements: [] });
  });

  it("answers unavailable under LORE_TRACE_BACKEND=utopia when no Utopia reader is configured", async () => {
    process.env.LORE_TRACE_BACKEND = "utopia";

    const res = await impact(
      { protocol: 2, files: [{ path: "src/a.ts", ranges: [[1, 5]] }] },
      AUTH,
    );

    expect(res.result).toMatchObject({ status: "unavailable", statements: [] });
  });

  it("answers unavailable under LORE_TRACE_BACKEND=both when Dgraph, which answers there, is not configured", async () => {
    process.env.LORE_TRACE_BACKEND = "both";
    useMirror();

    const res = await impact(
      { protocol: 2, files: [{ path: "src/a.ts", ranges: [[1, 5]] }] },
      AUTH,
    );

    expect(res.result).toMatchObject({ status: "unavailable", statements: [] });
  });

  it("measures the diff against the commit the Utopia coverage mirror recorded for o/r", async () => {
    process.env.LORE_TRACE_BACKEND = "utopia";
    useMirror({
      commit: "b".repeat(40),
      at: new Date("2026-11-20T10:00:00Z"),
    });

    const res = await impact({ protocol: 2, files: [] }, AUTH);

    expect(res.result).toMatchObject({
      status: "ok",
      graphCommit: "b".repeat(40),
      graphCommitAt: "2026-11-20T10:00:00.000Z",
    });
  });

  it("returns 401 when the token is unknown", async () => {
    delete process.env.LORE_INGEST_TOKEN;
    const res = await impact(
      { files: [] },
      { authorization: "Bearer not-a-real-token" },
    );

    expect(res.statusCode).toBe(401);
  });

  it("accepts a docs[] body carrying changed spec content without rejecting it", async () => {
    const res = await impact(
      {
        commit: "abc123",
        files: [],
        docs: [{ path: "specs/x/spec.md", content: "# X\n\nA MUST hold.\n" }],
      },
      AUTH,
    );

    expect(res.statusCode).toBe(200);
    expect(res.result).toMatchObject({ status: "unavailable" });
  });

  it("returns 400 on an unparseable body", async () => {
    const res = await buildServer(() => makePool() as any).inject({
      method: "POST",
      url: "/api/repos/o/r/impact",
      headers: AUTH,
      payload: "{not json",
    });

    expect(res.statusCode).toBe(400);
  });
});
