import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { enforceTrue } from "../../../lib/enforce.js";
import { segmentBlocks } from "../../../domain/spec-blocks.js";
import { docStatusPill } from "../../../domain/spec-status.js";
import { docDocument } from "../../../domain/utopia/docs/doc-text.js";
import { codeFileItems } from "../../../domain/utopia/test-coverage/code-statements.js";
import { testReportItems } from "../../../domain/utopia/test-coverage/test-report-statements.js";
import { statementNames } from "../../../domain/utopia/names.js";
import { segmentStatements } from "../../../domain/spec-segment.js";
import { utopiaReadsFrom } from "../../utopia/utopia-reads.js";
import { utopiaGraphReadsFrom } from "../../utopia/utopia-graph-reads.js";
import type { DgraphClientPort } from "../../memory-store.js";
import { NO_COVERAGE_BASELINE } from "./trace-port.js";
import type { MirroredDocRecords } from "./mirrored-docs-pg.js";
import { DgraphTrace } from "./trace-dgraph.js";
import { UtopiaTrace } from "./trace-utopia.js";
import {
  comparableCallers,
  comparableCoveringTests,
  comparableDocument,
  comparableEntries,
  comparableGraph,
  comparableGraphContext,
  comparablePaths,
  comparableRing,
  comparableStatementsAt,
  comparableSummaries,
} from "./trace-comparable.js";
import type { TracePort } from "./trace-port.js";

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
  "- FR1 — The counter adds one per round, as ADR-52 decided. ([validated by counts rounds](../../src/a.test.ts#L4), [`count.ts@1a2b3c4d`](../../src/count.ts#L11))",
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
  anchoredAt: { "src/c.test.ts": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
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

const FR1 = { "Statement.text": STATEMENTS[1]["Statement.text"] };
const FR2 = { "Statement.text": STATEMENTS[2]["Statement.text"] };

const DGRAPH_STATEMENTS_AT: Record<string, unknown> = {
  "src/count.ts": {
    tests: [],
    code: [{ start: 12, stmts: [FR1] }],
    covs: [
      { file: [{ "file|ranges": "14-18,30-32" }], tc: [{ stmts: [FR2] }] },
    ],
  },
  "src/a.test.ts": {
    tests: [{ start: 2, end: 6, stmts: [FR1] }],
    code: [],
    covs: [],
  },
};

const DGRAPH_COVERING = [
  {
    file: [{ "file|ranges": "14-18,30-32" }],
    tc: [{ "TestChunk.file_path": "src/c.test.ts", stmts: [FR2] }],
  },
];

const callGraphOf = (symbol: string, caller: Record<string, unknown>) => ({
  target: [{ "CodeChunk.symbol_name": symbol, callers: [caller] }],
});

const contextRow = (statement: (typeof STATEMENTS)[number]) => ({
  ...statement,
  "Statement.xid": `${REPO}|${SPEC_PATH}|${statement["Statement.ordinal"]}`,
  section: { "Section.heading": "Requirements" },
});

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

DGRAPH_ANSWERS.push(
  [
    /tests\(func: eq\(TestChunk\.file_path/,
    (vars) =>
      DGRAPH_STATEMENTS_AT[vars.$fp] ?? { tests: [], code: [], covs: [] },
  ],
  [
    /covs\(func:/,
    (vars) => ({
      covs: vars.$fx === `${REPO}|src/count.ts` ? DGRAPH_COVERING : [],
    }),
  ],
  [
    /callers: ~CodeChunk\.references/,
    (vars) =>
      vars.$symbol === "count"
        ? callGraphOf("count", {
            "CodeChunk.file_path": "src/run.ts",
            "CodeChunk.symbol_name": "run",
            "CodeChunk.start_line": 3,
          })
        : { target: [] },
  ],
  [
    /callers: CodeChunk\.references/,
    (vars) =>
      vars.$symbol === "run"
        ? callGraphOf("run", {
            "CodeChunk.file_path": "src/count.ts",
            "CodeChunk.symbol_name": "count",
            "CodeChunk.start_line": 12,
          })
        : { target: [] },
  ],
  [
    /query gc\(/,
    () => ({
      q: [
        {
          ...SPEC_NODE,
          "Spec.title": "Feature Specification: Counting",
          stmts: STATEMENTS.filter((s) => "vb" in s).map(contextRow),
        },
      ],
    }),
  ],
);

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
  coverageSource: async (repo) =>
    repo === REPO ? { kbId: "kb-1", sourceId: "src-cov" } : null,
  itemIds: async (_repo, key) => COVERAGE_IDS[key] ?? [],
  coverageBaseline: async () => NO_COVERAGE_BASELINE,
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

const COVERAGE_ITEMS = [
  ...codeFileItems({
    repo: REPO,
    path: "src/count.ts",
    symbols: [
      {
        name: "count",
        kind: "function",
        exported: true,
        anchorHash: "1a2b3c4d",
        extends: [],
        implements: [],
        startLine: 12,
        endLine: 20,
        calls: [],
      },
    ],
    imports: [],
  }),
  ...codeFileItems({
    repo: REPO,
    path: "src/run.ts",
    symbols: [
      {
        name: "run",
        kind: "function",
        exported: true,
        anchorHash: null,
        extends: [],
        implements: [],
        startLine: 3,
        endLine: 8,
        calls: ["count", "lost"],
      },
    ],
    imports: [
      { local: "count", imported: "count", fromPath: "./count.js" },
      { local: "lost", imported: "lost", fromPath: "./gone.js" },
    ],
  }),
  ...codeFileItems({
    repo: REPO,
    path: "src/old.ts",
    symbols: [
      {
        name: "tick",
        kind: "function",
        exported: true,
        anchorHash: null,
        extends: [],
        implements: [],
        startLine: 1,
        endLine: 4,
        calls: [],
      },
    ],
    imports: [],
  }),
  ...testReportItems({
    repo: REPO,
    specs: new Map([[SPEC_PATH, SPEC]]),
    tests: [
      {
        id: "t1",
        name: "counts rounds",
        file: "src/a.test.ts",
        startLine: 2,
        endLine: 6,
        spec: `${SPEC_PATH}#1`,
      },
      {
        id: "t9",
        name: "stops at ten",
        file: "src/c.test.ts",
        spec: [`${SPEC_PATH}#3`, `${SPEC_PATH}#2`],
      },
    ],
    results: [
      { id: "t1", passed: true, covered: [] },
      {
        id: "t9",
        passed: false,
        covered: [
          { file: "src/count.ts", startLine: 14, endLine: 18 },
          { file: "src/count.ts", startLine: 30, endLine: 32 },
        ],
      },
    ],
    definitions: new Map([
      ["src/count.ts", [{ symbol: "count", start: 12, end: 20 }]],
    ]),
  }),
];

const keyOf = (id: string) =>
  id.startsWith("code:") ? id.replace(/(\.\d+)+$/, "") : id.replace(/#.*$/, "");

const COVERAGE_IDS: Record<string, string[]> = {};

for (const { externalId } of COVERAGE_ITEMS) {
  COVERAGE_IDS[keyOf(externalId)] = [
    ...(COVERAGE_IDS[keyOf(externalId)] ?? []),
    externalId,
  ];
}

const BY_COVERAGE_ID =
  "/api/v1/kbs/kb-1/sources/src-cov/documents/by-external-id?external_id=";

const STATEMENT_NAMES = statementNames(
  REPO,
  SPEC_PATH,
  segmentStatements(SPEC),
);

const STATEMENT_NAME = (ordinal: number) => STATEMENT_NAMES.get(ordinal) ?? "";

const NODES: Record<string, [string, string, string]> = {
  "file-count": [`${REPO}:src/count.ts`, "source_file", "SourceFile"],
  "file-a": [`${REPO}:src/a.test.ts`, "source_file", "SourceFile"],
  "def-count": [
    `${REPO}:src/count.ts#count`,
    "code_definition",
    "CodeDefinition",
  ],
  "def-run": [`${REPO}:src/run.ts#run`, "code_definition", "CodeDefinition"],
  "def-lost": [`${REPO}:src/gone.ts#lost`, "code_definition", "CodeDefinition"],
  "def-tick": [`${REPO}:src/old.ts#tick`, "code_definition", "CodeDefinition"],
  "test-a": [`${REPO}:src/a.test.ts::counts rounds`, "test", "Test"],
  "test-c": [`${REPO}:src/c.test.ts::stops at ten`, "test", "Test"],
  "stmt-1": [STATEMENT_NAME(1), "statement", "Statement"],
  "stmt-2": [STATEMENT_NAME(2), "statement", "Statement"],
  "stmt-3": [STATEMENT_NAME(3), "statement", "Statement"],
};

const nodeOf = (id: string) => ({
  id,
  name: NODES[id][0],
  type_key: NODES[id][1],
  type_label: NODES[id][2],
  degree: 1,
});

const fact = (direction: "in" | "out", predicate: string, other: string) => ({
  id: `${direction}-${predicate}-${other}`,
  direction,
  predicate_key: predicate,
  other_id: other,
  other_name: NODES[other][0],
  other_type: NODES[other][2],
  object_value: null,
  recorded_at: "2026-11-25T08:00:00Z",
  document_ids: [],
});

const FACTS: Record<string, ReturnType<typeof fact>[]> = {
  "file-count": [
    fact("out", "defines", "def-count"),
    fact("in", "implemented_by", "stmt-1"),
    fact("in", "covers", "test-c"),
  ],
  "file-a": [fact("out", "contains", "test-a")],
  "def-count": [
    fact("in", "covers", "test-c"),
    fact("in", "references", "def-run"),
    fact("in", "references", "def-tick"),
  ],
  "def-run": [
    fact("out", "references", "def-count"),
    fact("out", "references", "def-lost"),
  ],
  "test-a": [
    fact("in", "validated_by", "stmt-1"),
    fact("in", "validated_by", "stmt-2"),
  ],
  "test-c": [
    fact("in", "violated_by", "stmt-3"),
    fact("in", "violated_by", "stmt-2"),
  ],
};

const NAMED: Record<string, string[]> = {
  [`${REPO}:src/count.ts`]: ["file-count"],
  [`${REPO}:src/a.test.ts`]: ["file-a"],
};

const CONTAINED = ["#count", "#run"];

const containing = (text: string) =>
  Object.keys(NODES).filter((id) =>
    NODES[id][0].toLowerCase().includes(text.toLowerCase()),
  );

const ENTITIES = "/api/v1/kbs/kb-1/entities";

const storedItem = (pushed: (typeof COVERAGE_ITEMS)[number]) => ({
  id: `id-${pushed.externalId}`,
  external_id: pushed.externalId,
  filename: pushed.externalId,
  status: "ready",
  doc_time: null,
  version: 1,
  content: JSON.stringify({ e: pushed.e, s: pushed.s }),
});

const UTOPIA_GRAPH: Record<string, unknown> = Object.fromEntries([
  ...Object.entries(NAMED).map(([name, ids]) => [
    `${ENTITIES}?q=${encodeURIComponent(name)}&exact=true&limit=100&offset=0`,
    { entities: ids.map(nodeOf), total: ids.length },
  ]),
  ...CONTAINED.map((text) => [
    `${ENTITIES}?q=${encodeURIComponent(text)}&limit=100&offset=0`,
    { entities: containing(text).map(nodeOf), total: containing(text).length },
  ]),
  ...Object.entries(FACTS).map(([id, facts]) => [
    `${ENTITIES}/${id}`,
    { entity: nodeOf(id), facts },
  ]),
  ...COVERAGE_ITEMS.map((pushed) => [
    `${BY_COVERAGE_ID}${encodeURIComponent(pushed.externalId)}`,
    storedItem(pushed),
  ]),
]);

const NO_ENTITIES = { entities: [], total: 0 };

const routeOf = (url: string) =>
  UTOPIA_DOCS[url] ??
  UTOPIA_GRAPH[url] ??
  (url.startsWith(`${ENTITIES}?`) ? NO_ENTITIES : undefined);

const COUNT_SPAN = { file: "src/count.ts", startLine: 12, endLine: 15 };

const CASES: Array<[string, (port: TracePort) => Promise<unknown>]> = [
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
  [
    "statementsAt lines 12-15 of src/count.ts",
    async (port) =>
      comparableStatementsAt(await port.statementsAt(REPO, COUNT_SPAN)),
  ],
  [
    "statementsAt lines 3-4 of the test file src/a.test.ts",
    async (port) =>
      comparableStatementsAt(
        await port.statementsAt(REPO, {
          file: "src/a.test.ts",
          startLine: 3,
          endLine: 4,
        }),
      ),
  ],
  [
    "testsCovering src/count.ts",
    async (port) =>
      comparableCoveringTests(
        await port.testsCovering(REPO, { file: "src/count.ts" }),
      ),
  ],
  [
    "testsCovering lines 40-50 of src/count.ts, which no test ran",
    async (port) =>
      comparableCoveringTests(
        await port.testsCovering(REPO, {
          file: "src/count.ts",
          ranges: [[40, 50]],
        }),
      ),
  ],
  [
    "testsCovering lines 14-15 of src/count.ts",
    async (port) =>
      comparableCoveringTests(
        await port.testsCovering(REPO, {
          file: "src/count.ts",
          ranges: [[14, 15]],
        }),
      ),
  ],
  [
    "the callers of count",
    async (port) =>
      comparableCallers(await port.callers(REPO, "count", "callers")),
  ],
  [
    "the callees of run",
    async (port) =>
      comparableCallers(await port.callers(REPO, "run", "callees")),
  ],
  [
    "graphContext",
    async (port) => comparableGraphContext(await port.graphContext(REPO)),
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
let batched: UtopiaTrace;
const dgraph = new DgraphTrace(fakeDgraph);

const batchedAsked: string[] = [];

const BATCHED = "/batched";

const BATCH_ROUTE =
  /^(\/api\/v1\/kbs\/[^/]+\/sources\/[^/]+\/documents)\/by-external-ids$/;

const batchOf = (url: string, body: string) => {
  const documents = `${BATCH_ROUTE.exec(url)?.[1]}/by-external-id?external_id=`;
  const ids: string[] = JSON.parse(body).external_ids;
  const stored = ids.map((id) =>
    routeOf(`${documents}${encodeURIComponent(id)}`),
  );

  return {
    documents: stored.filter((document) => document !== undefined),
    missing: ids.filter((_id, at) => stored[at] === undefined),
  };
};

const bodyOf = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = "";

    req.on("data", (chunk) => (body += String(chunk)));
    req.on("end", () => resolve(body));
  });

const batchedAnswer = (method: string, url: string, body: string) => {
  batchedAsked.push(`${method} ${url.split("?")[0]}`);

  return method === "POST" && BATCH_ROUTE.test(url)
    ? batchOf(url, body)
    : routeOf(url);
};

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await bodyOf(req);
    const asked = req.url ?? "";
    const stored = asked.startsWith(`${BATCHED}/`)
      ? batchedAnswer(req.method ?? "", asked.slice(BATCHED.length), body)
      : routeOf(asked);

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
  utopia = utopiaTraceAt(`http://127.0.0.1:${address.port}/`);
  batched = utopiaTraceAt(`http://127.0.0.1:${address.port}${BATCHED}/`);
});

function utopiaTraceAt(url: string): UtopiaTrace {
  const env = { UTOPIA_API_URL: url, UTOPIA_TOKEN: "utp_pat_1" };
  const reads = utopiaReadsFrom(env, { retryDelayMs: 1 });
  const graph = utopiaGraphReadsFrom(env, { retryDelayMs: 1 });

  enforceTrue(reads && graph, Error, "reads not configured");

  return new UtopiaTrace(records, reads, graph, async (_repo, path) =>
    path in SOURCES ? SOURCES[path] : null,
  );
}

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("TracePort contract: DgraphTrace and UtopiaTrace", () => {
  it.each(CASES)(
    "agree on %s for the counting spec of o/r",
    async (_read, ask) => {
      expect(await ask(utopia)).toEqual(await ask(dgraph));
    },
  );

  it.each(CASES)(
    "agree on %s for the counting spec of o/r when Utopia answers the coverage items in batches",
    async (_read, ask) => {
      expect(await ask(batched)).toEqual(await ask(dgraph));
    },
  );

  it("reads the coverage items of testsCovering src/count.ts in three batch requests, its code, lines and test items, and none one by one, when Utopia has the batch route", async () => {
    batchedAsked.length = 0;
    await batched.testsCovering(REPO, { file: "src/count.ts" });
    const coverage = batchedAsked.filter((asked) =>
      asked.includes("/sources/src-cov/"),
    );

    expect({
      batches: coverage.filter((asked) => asked.endsWith("/by-external-ids"))
        .length,
      single: coverage.filter((asked) => asked.endsWith("/by-external-id"))
        .length,
    }).toEqual({ batches: 3, single: 0 });
  });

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

  it("read FR1 implemented and FR2 covered at src/count.ts:12-15, src/c.test.ts covering 14-18 and 30-32 for FR2, and run calling count at line 3, from both stores", async () => {
    const answers = await Promise.all(
      [dgraph, utopia].map(async (port) => ({
        reached: (await port.statementsAt(REPO, COUNT_SPAN)).map(
          ({ text, via }) => `${via} ${text.slice(0, 3)}`,
        ),
        covering: (
          await port.testsCovering(REPO, { file: "src/count.ts" })
        ).map(({ testFile, statement, ranges }) => [
          testFile,
          statement?.slice(0, 3),
          ranges,
        ]),
        callers: await port.callers(REPO, "count", "callers"),
      })),
    );
    const expected = {
      reached: ["implemented FR1", "covered FR2"],
      covering: [
        [
          "src/c.test.ts",
          "FR2",
          [
            [14, 18],
            [30, 32],
          ],
        ],
      ],
      callers: [{ filePath: "src/run.ts", symbol: "run", startLine: 3 }],
    };

    expect(answers).toEqual([expected, expected]);
  });

  it("reports run but not tick as calling count, though tick's entity still lists the call its later push dropped, from both stores", async () => {
    const callers = await Promise.all(
      [dgraph, utopia].map(async (port) =>
        (await port.callers(REPO, "count", "callers")).map((c) => c.symbol),
      ),
    );

    expect(callers).toEqual([["run"], ["run"]]);
  });

  it("returns every range src/c.test.ts ran in src/count.ts, 14-18 and 30-32, for a question about lines 14-15, from both stores", async () => {
    const ranges = await Promise.all(
      [dgraph, utopia].map(async (port) =>
        (
          await port.testsCovering(REPO, {
            file: "src/count.ts",
            ranges: [[14, 15]],
          })
        ).map((test) => test.ranges),
      ),
    );
    const expected = [
      [
        [14, 18],
        [30, 32],
      ],
    ];

    expect(ranges).toEqual([expected, expected]);
  });

  it("read FR1's code link written at line 11 at line 12, where count's declaration carrying its hash now stands, from both stores", async () => {
    const lines = await Promise.all(
      [dgraph, utopia].map(
        async (port) =>
          (await port.document(REPO, SPEC_PATH)).statements[1].links.find(
            (link) => link.kind === "code",
          )?.line,
      ),
    );

    expect(lines).toEqual([12, 12]);
  });
});
