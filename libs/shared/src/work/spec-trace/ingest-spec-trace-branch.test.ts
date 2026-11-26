import { describe, it, expect, beforeAll } from "vitest";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import * as dgraph from "dgraph-js-http";
import { findRepoRoot } from "../../lib/repo-root.js";
import { dgraphReachable } from "../../lib/dgraph-test-gate.js";
import { ingestSpecTrace } from "./ingest-spec-trace.js";
import { readGraphBaseline } from "../../outbound/spec-trace/graph-baseline.js";

const DGRAPH_HTTP = process.env.DGRAPH_HTTP ?? "http://localhost:8081";
const APPLIER = join(
  findRepoRoot(),
  "scripts",
  "infra",
  "setup-spec-trace-schema.sh",
);

const reachable = await dgraphReachable();

const BRANCH = "lore/impl/issue-9";

function report() {
  return {
    commit: "branchsha",
    branch: BRANCH,
    tests: [
      {
        id: "src/widget.test.ts::adds",
        name: "adds",
        file: "src/widget.test.ts",
        startLine: 4,
        endLine: 9,
        spec: "specs/widget/spec.md#1",
      },
    ],
    results: [
      {
        id: "src/widget.test.ts::adds",
        passed: true,
        covered: [{ file: "src/widget.ts", startLine: 1, endLine: 20 }],
      },
    ],
  };
}

describe.skipIf(!reachable)(
  "ingest of a report naming a branch (live Dgraph)",
  () => {
    const client = new dgraph.DgraphClient(
      new dgraph.DgraphClientStub(DGRAPH_HTTP),
    );

    beforeAll(() => {
      execFileSync("bash", [APPLIER], {
        env: { ...process.env, DGRAPH_HTTP },
        stdio: "pipe",
      });
    });

    async function readGraph(
      query: string,
      vars: Record<string, string>,
    ): Promise<Record<string, unknown>> {
      const txn = client.newTxn();

      try {
        return ((await txn.queryWithVars(query, vars)).data ?? {}) as Record<
          string,
          unknown
        >;
      } finally {
        await txn.discard().catch(() => {});
      }
    }

    const testChunksOf = async (scopeKey: string) =>
      (
        (await readGraph(
          `query q($repo: string) { tc(func: eq(TestChunk.repo, $repo)) { TestChunk.file_path } }`,
          { $repo: scopeKey },
        )) as { tc?: unknown[] }
      ).tc ?? [];

    it("writes main's test chunks and baseline when the report names a branch", async () => {
      const repo = `spec-trace/${randomUUID()}`;

      await ingestSpecTrace(client, repo, "test-report", report());

      expect(await testChunksOf(repo)).not.toEqual([]);
      expect(await readGraphBaseline(client, repo)).toMatchObject({
        commit: "branchsha",
      });
    });
  },
);
