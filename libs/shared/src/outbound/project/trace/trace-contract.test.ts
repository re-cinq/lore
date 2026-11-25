import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import { enforceTrue } from "../../../lib/enforce.js";
import { segmentBlocks } from "../../../domain/spec-blocks.js";
import { docStatusPill } from "../../../domain/spec-status.js";
import { docDocument } from "../../../domain/utopia/docs/doc-text.js";
import { utopiaReadsFrom } from "../../utopia/utopia-reads.js";
import type { DgraphClientPort } from "../../memory-store.js";
import type { MirroredDocRecords } from "./mirrored-docs-pg.js";
import { DgraphTrace } from "./trace-dgraph.js";
import { UtopiaTrace } from "./trace-utopia.js";
import {
  comparableDocument,
  comparableEntries,
  comparableGraph,
  comparablePaths,
  comparableRing,
  comparableSummaries,
} from "./trace-comparable.js";
import type { TraceDocumentReads } from "./trace-port.js";

const REPO = "o/r";
const SPEC_PATH = "specs/count/spec.md";
const ADR_PATH = "adrs/ADR-052-utopia.md";
const MISSING = "specs/gone/spec.md";

const SPEC = [
  "# Feature Specification: Counting",
  "",
  "| Field | Value |",
  "| ----- | ----- |",
  "| Status | Shipped |",
  "",
  "## Background",
  "",
  "Counting started as a script in 2024.",
  "",
  "## Requirements",
  "",
  "- FR1 — The counter adds one per round, as ADR-52 decided. ([validated by counts rounds](../../src/a.test.ts#L4), [`count.ts@1a2b3c4d`](../../src/count.ts#L12))",
  "- FR2 — The counter stops at ten.",
  "",
  "## Acceptance Criteria",
  "",
  "- The counter reads ten after ten rounds. ([validated by reads ten](../../src/b.test.ts#L3))",
  "",
].join("\n");

const ADR = [
  "---",
  "adr_number: 52",
  'title: "The chain is mirrored into Utopia"',
  "status: accepted",
  "---",
  "",
  "# ADR-052: The chain is mirrored into Utopia",
  "",
  "Lore writes every spec into Utopia beside Dgraph.",
  "",
].join("\n");

const SOURCES: Record<string, string> = { [SPEC_PATH]: SPEC, [ADR_PATH]: ADR };

const RUN = {
  tests: [
    {
      id: "t9",
      name: "stops at ten",
      file: "src/c.test.ts",
      spec: `${SPEC_PATH}#2`,
    },
  ],
  outcomes: { t9: false },
};

const FR1_LINKS = {
  vb: [
    {
      uid: "0x40",
      "TestChunk.file_path": "src/a.test.ts",
      "TestChunk.test_name": "counts rounds",
      "TestChunk.start_line": 2,
    },
  ],
  ib: [
    {
      uid: "0x50",
      "CodeChunk.file_path": "src/count.ts",
      "CodeChunk.start_line": 12,
    },
  ],
  db: [{ uid: "0x60", "ADR.file_path": ADR_PATH, "ADR.number": 52 }],
};

const FR2_LINKS = {
  vb: [{ uid: "0x41", "TestChunk.file_path": "src/c.test.ts" }],
};

const AC_LINKS = {
  vb: [
    {
      uid: "0x42",
      "TestChunk.file_path": "src/b.test.ts",
      "TestChunk.test_name": "reads ten",
      "TestChunk.start_line": 3,
    },
  ],
};

const SECTIONS = [
  {
    uid: "0x10",
    "Section.heading": "Background",
    "Section.ordinal": 0,
    "Section.level": 2,
  },
  {
    uid: "0x11",
    "Section.heading": "Requirements",
    "Section.ordinal": 1,
    "Section.level": 2,
  },
];

const STATEMENTS = [
  {
    uid: "0x20",
    "Statement.ordinal": 0,
    "Statement.text": "Counting started as a script in 2024.",
    "Statement.kind": "sentence",
    "Statement.testability": "untestable",
    sec: { uid: "0x10" },
  },
  {
    uid: "0x21",
    "Statement.ordinal": 1,
    "Statement.text": SPEC.split("\n")[12].slice(2),
    "Statement.kind": "list-item",
    "Statement.testability": "testable",
    sec: { uid: "0x11" },
    ...FR1_LINKS,
  },
  {
    uid: "0x22",
    "Statement.ordinal": 2,
    "Statement.text": "FR2 — The counter stops at ten.",
    "Statement.kind": "list-item",
    "Statement.testability": "testable",
    "Statement.violated": true,
    sec: { uid: "0x11" },
    ...FR2_LINKS,
  },
];

const CRITERIA = [
  {
    uid: "0x30",
    "AcceptanceCriterion.ordinal": 3,
    "AcceptanceCriterion.text": SPEC.split("\n")[17].slice(2),
    ...AC_LINKS,
  },
];

const SPEC_NODE = { uid: "0x1", "Spec.file_path": SPEC_PATH };

const DGRAPH_ANSWERS: Array<
  [RegExp, (vars: Record<string, string>) => unknown]
> = [
  [/query specs\(/, () => ({ q: [{ "Spec.file_path": SPEC_PATH }] })],
  [/query adrs\(/, () => ({ q: [{ "ADR.file_path": ADR_PATH }] })],
  [
    /query allSpecs/,
    () => ({ q: [{ "Spec.repo": REPO, "Spec.file_path": SPEC_PATH }] }),
  ],
  [
    /query allAdrs/,
    () => ({ q: [{ "ADR.repo": REPO, "ADR.file_path": ADR_PATH }] }),
  ],
  [
    /query traceDoc\(/,
    (vars) => ({
      q:
        vars.$xid === `${REPO}|${SPEC_PATH}`
          ? [
              {
                ...SPEC_NODE,
                "Spec.title": "Feature Specification: Counting",
                sections: SECTIONS,
                stmts: STATEMENTS,
                acs: CRITERIA,
              },
            ]
          : [],
    }),
  ],
  [
    /query ring\(/,
    (vars) => ({
      q:
        vars.$xid === `${REPO}|${SPEC_PATH}`
          ? [
              {
                uid: "0x1",
                sections: SECTIONS,
                stmts: STATEMENTS.map((s) => ({
                  ...s,
                  v: "vb" in s ? s.vb.length : 0,
                })),
              },
            ]
          : [],
    }),
  ],
  [
    /query specGraph\(/,
    (vars) => ({
      q:
        vars.$fp === SPEC_PATH
          ? [
              {
                ...SPEC_NODE,
                feature: { uid: "0x2", "Feature.path": "specs/count" },
                stmts: STATEMENTS.filter((s) => "vb" in s),
                acs: CRITERIA,
              },
            ]
          : [],
      tests: [],
    }),
  ],
  [
    /Block\.file_path/,
    (vars) => ({
      blocks: (vars.$fp in SOURCES ? segmentBlocks(SOURCES[vars.$fp]) : []).map(
        (block) => ({
          "Block.ordinal": block.ordinal,
          "Block.kind": block.kind,
          "Block.text": block.text,
          ...(block.level === undefined ? {} : { "Block.level": block.level }),
        }),
      ),
    }),
  ],
];

const LISTED = [
  {
    kind: "spec",
    repo: REPO,
    path: SPEC_PATH,
    status: docStatusPill(SPEC, "spec"),
  },
  {
    kind: "adr",
    repo: REPO,
    path: ADR_PATH,
    status: docStatusPill(ADR, "adr"),
  },
];

const records: MirroredDocRecords = {
  listed: async (kind, repo) =>
    LISTED.filter(
      (doc) => doc.kind === kind && (repo ?? REPO) === doc.repo,
    ).map(({ repo: owner, path, status }) => ({ repo: owner, path, status })),
  docsSource: async (repo) =>
    repo === REPO ? { kbId: "kb-1", sourceId: "src-docs" } : null,
  latestRun: async () => RUN,
};

const BY_EXTERNAL_ID =
  "/api/v1/kbs/kb-1/sources/src-docs/documents/by-external-id?external_id=";

const storedDoc = (path: string, kind: "spec" | "adr") => ({
  id: `id-${path}`,
  external_id: `doc:${path}`,
  filename: path,
  status: "ready",
  doc_time: null,
  version: 1,
  content: docDocument({ repo: REPO, path, content: SOURCES[path], kind })
    .content,
});

const UTOPIA_DOCS: Record<string, unknown> = {
  [`${BY_EXTERNAL_ID}${encodeURIComponent(`doc:${SPEC_PATH}`)}`]: storedDoc(
    SPEC_PATH,
    "spec",
  ),
  [`${BY_EXTERNAL_ID}${encodeURIComponent(`doc:${ADR_PATH}`)}`]: storedDoc(
    ADR_PATH,
    "adr",
  ),
};

const CASES: Array<[string, (port: TraceDocumentReads) => Promise<unknown>]> = [
  ["listSpecs", async (port) => comparablePaths(await port.listSpecs(REPO))],
  ["listAdrs", async (port) => comparablePaths(await port.listAdrs(REPO))],
  [
    "specSummaries",
    async (port) => comparableSummaries(await port.specSummaries(REPO)),
  ],
  [
    "adrSummaries",
    async (port) => comparableSummaries(await port.adrSummaries(REPO)),
  ],
  [
    "document",
    async (port) => comparableDocument(await port.document(REPO, SPEC_PATH)),
  ],
  ["source of the spec", (port) => port.source(REPO, SPEC_PATH)],
  ["source of the ADR", (port) => port.source(REPO, ADR_PATH)],
  ["ring", async (port) => comparableRing(await port.ring(REPO, SPEC_PATH))],
  ["graph", async (port) => comparableGraph(await port.graph(REPO, SPEC_PATH))],
  ["allSpecs", async (port) => comparableEntries(await port.allSpecs())],
  ["allAdrs", async (port) => comparableEntries(await port.allAdrs())],
  [
    "document of a spec neither holds",
    async (port) => comparableDocument(await port.document(REPO, MISSING)),
  ],
  ["source of a spec neither holds", (port) => port.source(REPO, MISSING)],
  [
    "ring of a spec neither holds",
    async (port) => comparableRing(await port.ring(REPO, MISSING)),
  ],
  [
    "graph of a spec neither holds",
    async (port) => comparableGraph(await port.graph(REPO, MISSING)),
  ],
];

const fakeDgraph: DgraphClientPort = {
  newTxn: () => ({
    queryWithVars: async (query: string, vars: Record<string, string> = {}) => {
      const answer = DGRAPH_ANSWERS.find(([pattern]) => pattern.test(query));

      enforceTrue(answer, Error, `no fake answer for ${query.slice(0, 40)}`);

      return { data: answer[1](vars) } as never;
    },
    discard: async () => {},
    mutate: async () => {},
  }),
};

let server: Server;
let utopia: UtopiaTrace;
const dgraph = new DgraphTrace(fakeDgraph);

beforeAll(async () => {
  server = createServer((req, res) => {
    const stored = UTOPIA_DOCS[req.url ?? ""];

    res.setHeader("content-type", "application/json");
    res.statusCode = stored ? 200 : 404;
    res.end(JSON.stringify(stored ?? { error: "Not found" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  enforceTrue(
    address !== null && typeof address !== "string",
    Error,
    "no server address",
  );
  const reads = utopiaReadsFrom(
    {
      UTOPIA_API_URL: `http://127.0.0.1:${address.port}/`,
      UTOPIA_TOKEN: "utp_pat_1",
    },
    { retryDelayMs: 1 },
  );

  enforceTrue(reads, Error, "reads not configured");
  utopia = new UtopiaTrace(records, reads);
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("TracePort contract: DgraphTrace and UtopiaTrace", () => {
  it.each(CASES)(
    "agree on %s for the counting spec of o/r",
    async (_read, ask) => {
      expect(await ask(utopia)).toEqual(await ask(dgraph));
    },
  );

  it("read the counting spec's four statements, FR2 violated, and its graph's three linked statements from both stores", async () => {
    const answers = await Promise.all(
      [dgraph, utopia].map(async (port) => ({
        statements: (await port.document(REPO, SPEC_PATH)).statements.length,
        violated: (await port.document(REPO, SPEC_PATH)).statements[2].violated,
        linked: (await port.graph(REPO, SPEC_PATH)).links.filter(
          (link) => link.kind === "in_spec",
        ).length,
      })),
    );

    expect(answers).toEqual([
      { statements: 4, violated: true, linked: 3 },
      { statements: 4, violated: true, linked: 3 },
    ]);
  });
});
