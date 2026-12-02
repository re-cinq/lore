import { afterEach, describe, expect, it, vi } from "vitest";
import Hapi from "@hapi/hapi";
import type { SpecTraceOutcome } from "@re-cinq/lore-shared";
import type { AuditLogEntry } from "@re-cinq/lore-shared/project/audit/audit-port.js";
import { ingestDeltaRoute, type IngestDeltaDeps } from "./ingest-delta.js";
import { defaultDeps } from "./ingest-delta-deps.js";

afterEach(() => {
  vi.restoreAllMocks();
});

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

const OUTCOME: SpecTraceOutcome = {
  kind: "test-report",
  testChunks: 17,
  validatedBy: 11,
  violated: 3,
  coverageNodes: 23,
  coversEdges: 41,
};

describe("Spec-trace ingest observability (acceptance)", () => {
  it("logs one summary line with the SpecTraceOutcome counts on a default-branch test-report ingest", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { server } = await serverWith();

    const response = await postTestReport(server);

    const lines = logged.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.startsWith("spec-trace ingest"));

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.payload)).toEqual({
      kind: "test-report",
      commit: SHA_B,
      state: "advanced",
      projected: 0,
      deleted: 0,
      test_chunks: 17,
      pruned_test_files: 0,
    });
    expect(lines).toEqual([
      expect.stringMatching(
        /^(?!.*\n)(?=.*re-cinq\/lore)(?=.*(?<!b)bbbbbbbbb(?!b))(?=.*\b17\b)(?=.*\b11\b)(?=.*\b3\b)(?=.*\b23\b)(?=.*\b41\b).*$/,
      ),
    ]);
  });

  it("writes one spec_trace_ingest audit row with the SpecTraceOutcome counts on a default-branch test-report ingest", async () => {
    const { server, auditEntries } = await serverWith();

    const response = await postTestReport(server);

    expect(response.statusCode).toBe(200);
    expect(auditEntries).toEqual([
      expect.objectContaining({
        event_type: "spec_trace_ingest",
        repo: "re-cinq/lore",
        payload: expect.objectContaining({
          commit: SHA_B,
          kind: "test-report",
          testChunks: 17,
          validatedBy: 11,
          violated: 3,
          coverageNodes: 23,
          coversEdges: 41,
        }),
      }),
    ]);
  });
});

async function serverWith() {
  const server = Hapi.server();
  const auditEntries: AuditLogEntry[] = [];

  server.auth.scheme("stub", () => ({
    authenticate: (_request, h) => h.authenticated({ credentials: {} }),
  }));
  server.auth.strategy("bearer-scope", "stub");
  server.auth.default("bearer-scope");

  const pool = poolWith([
    [/INSERT INTO pipeline\.ingest_state/, [{ commit_sha: SHA_B }]],
    [/SELECT commit_sha/, [{ commit_sha: SHA_A }]],
  ]);

  const deps = {
    ...defaultDeps(),
    dgraph: () => ({ mutate: async () => undefined }) as never,
    ingestReport: async () => OUTCOME,
    pruneTests: async () => ({ prunedChunks: 0 }),
    listTests: async () => [],
    defaultBranch: async () => "main",
    markIngested: async () => undefined,
    mirrorReport: async () => undefined,
    unmirrorTests: async () => undefined,
    audit: async (entry: AuditLogEntry) => {
      auditEntries.push(entry);
    },
  } as IngestDeltaDeps;

  server.route(ingestDeltaRoute(() => pool, deps));

  return { server, auditEntries };
}

function poolWith(resultsBySql: Array<[RegExp, unknown[]]>) {
  return {
    query: async (sql: string) => {
      const match = resultsBySql.find(([re]) => re.test(sql));

      return { rows: match ? match[1] : [], rowCount: match?.[1].length ?? 0 };
    },
  } as never;
}

function postTestReport(server: Hapi.Server) {
  return server.inject({
    method: "POST",
    url: "/api/repos/re-cinq/lore/ingest",
    payload: {
      kind: "test-report",
      commit: SHA_B,
      base_commit: SHA_A,
      report: {
        commit: SHA_B,
        branch: "main",
        tests: [{ id: "a.test.ts::t", name: "t", file: "a.test.ts" }],
        results: [{ id: "a.test.ts::t", passed: true, covered: [] }],
      },
    },
  });
}
