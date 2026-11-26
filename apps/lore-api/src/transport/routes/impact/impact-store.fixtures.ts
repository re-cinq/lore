/** A Utopia mirror for the impact route tests: an HTTP server holding one spec document, `specs/a/spec.md` of o/r, whose statement links `src/a.ts`, and a pool answering Lore's records of that mirror, with the coverage commit when one is given. */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

export const MIRRORED_STATEMENT = "The route MUST count requests.";

const SPEC_TEXT = [
  "File: specs/a/spec.md",
  "Repository: o/r",
  "Kind: spec",
  "",
  "# A Spec",
  "",
  "## Requirements",
  "",
  `${MIRRORED_STATEMENT} ([validated by counts](../../src/a.test.ts#L4); implemented by [\`a.ts\`](../../src/a.ts))`,
  "",
].join("\n");

export interface MirrorServer {
  url: string;
  asked: string[];
  close(): Promise<void>;
}

export async function startMirror(): Promise<MirrorServer> {
  const asked: string[] = [];
  const server: Server = createServer((req, res) => {
    asked.push(req.url ?? "");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(storedSpec()));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    asked,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function storedSpec() {
  return {
    id: "d-1",
    external_id: "doc:specs/a/spec.md",
    filename: "specs/a/spec.md",
    status: "ready",
    doc_time: null,
    version: 1,
    content: SPEC_TEXT,
  };
}

type MockPool = ReturnType<typeof makePool>;

/** The coverage commit the mirror recorded, and the source files whose code it pushed after. */
export interface MirroredCoverage {
  commit: string;
  at: Date;
  moved?: string[];
}

/** Lore's records of the mirror: the spec listed, the docs source, and the coverage commit when one is given. */
export function answerMirrorRecords(
  pool: MockPool,
  coverage?: MirroredCoverage,
): void {
  pool.query.mockImplementation(
    async (sql: string, params: unknown[] = []) => ({
      rows: recordsFor(sql, params, coverage),
    }),
  );
}

const RECORDS: Array<{
  table: RegExp;
  param: [number, string];
  rows: unknown[];
}> = [
  {
    table: /FROM lore\.utopia_pushed_items/,
    param: [0, "spec"],
    rows: [{ repo: "o/r", path: "specs/a/spec.md", status: null }],
  },
  {
    table: /FROM lore\.utopia_kind_sources/,
    param: [1, "docs"],
    rows: [{ kbId: "kb-1", sourceId: "src-docs" }],
  },
];

function recordsFor(
  sql: string,
  params: unknown[],
  coverage?: MirroredCoverage,
): unknown[] {
  const listed = RECORDS.find(
    ({ table, param: [at, value] }) => table.test(sql) && params[at] === value,
  );

  if (listed) {
    return listed.rows;
  }

  return /FROM pipeline\.ingest_state/.test(sql) ? coverageRows(coverage) : [];
}

function coverageRows(coverage?: MirroredCoverage): unknown[] {
  return coverage
    ? [
        {
          commit_sha: coverage.commit,
          updated_at: coverage.at,
          moved: coverage.moved ?? [],
        },
      ]
    : [];
}
