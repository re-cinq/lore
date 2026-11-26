import { describe, it, expect, afterAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import * as dgraph from "dgraph-js-http";
import { findRepoRoot } from "../../../lib/repo-root.js";
import { dgraphReachable } from "../../../lib/dgraph-test-gate.js";
import { makeDeleteRepoNodes } from "../../../outbound/spec-trace/test-helpers/delete-repo-nodes.js";
import { fetchTraceDocument } from "../../../outbound/spec-trace/trace-document-listing.js";
import { projectSpecFile } from "../../spec-trace/project-spec-file.js";
import { projectAdrFile } from "../../spec-trace/project-adr-file.js";
import { ingestTestReport } from "../../spec-trace/ingest-test-report.js";
import { mainScope } from "../../../domain/spec-trace/trace-scope.js";
import { parseAdrRefs } from "../../../domain/spec-trace/adr-refs.js";
import { docDocument } from "../../../domain/utopia/docs/doc-text.js";
import { mirroredTraceDocument } from "../../../domain/utopia/docs/mirrored-trace-document.js";
import type { TraceDocument } from "../../../domain/spec-trace/assemble-trace-document.js";

const DGRAPH_HTTP = process.env.DGRAPH_HTTP ?? "http://localhost:8081";
const ROOT = findRepoRoot();
const SPECS = [
  "specs/hapi-request-validation/spec.md",
  "specs/test-run-trace-binding/spec.md",
  "specs/graph-context-assembly/spec.md",
];
const REPORT = {
  tests: [
    {
      id: "src/parity.test.ts::passes",
      name: "passes",
      file: "src/parity.test.ts",
      spec: `${SPECS[0]}#3`,
    },
    {
      id: "src/parity.test.ts::fails",
      name: "fails",
      file: "src/parity-red.test.ts",
      spec: [`${SPECS[1]}#4`, `${SPECS[2]}#5`],
    },
  ],
  results: [
    { id: "src/parity.test.ts::passes", passed: true, covered: null },
    { id: "src/parity.test.ts::fails", passed: false, covered: null },
  ],
};
const OUTCOMES = {
  "src/parity.test.ts::passes": true,
  "src/parity.test.ts::fails": false,
};

const client = new dgraph.DgraphClient(
  new dgraph.DgraphClientStub(DGRAPH_HTTP),
);
const repo = `mirror-parity/${randomUUID()}`;
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const noVectors = async (texts: string[]) => texts.map(() => null);

const adrPaths = readdirSync(join(ROOT, "adrs"))
  .filter((name) => name.endsWith(".md"))
  .map((name) => `adrs/${name}`);

const citedAdrs = () => {
  const numbers = new Set(SPECS.flatMap((path) => parseAdrRefs(read(path))));

  return adrPaths.filter((path) =>
    numbers.has(Number(/ADR-0*(\d+)/.exec(path)?.[1])),
  );
};

async function projectIntoGraph(): Promise<void> {
  for (const filePath of citedAdrs()) {
    await projectAdrFile({ repo, filePath, content: read(filePath) }, client);
  }

  for (const filePath of SPECS) {
    await projectSpecFile({ repo, filePath, content: read(filePath) }, client, {
      embed: noVectors,
    });
  }
  await ingestTestReport(client, mainScope(repo), REPORT);
}

const fromMirror = (filePath: string) =>
  mirroredTraceDocument({
    repo,
    path: filePath,
    text: String(
      docDocument({
        repo,
        path: filePath,
        content: read(filePath),
        kind: "spec",
      }).content,
    ),
    adrPaths: citedAdrs(),
    run: {
      tests: REPORT.tests,
      outcomes: OUTCOMES,
      anchoredAt: Object.fromEntries(
        REPORT.tests.map((test) => [test.file, "head"]),
      ),
    },
    specsAt: new Map([["head", read(filePath)]]),
  });

const linkKey = (link: TraceDocument["statements"][number]["links"][number]) =>
  link.kind === "test"
    ? `test ${link.label} ${link.path}`
    : `${link.kind} ${link.label} ${link.path} ${link.line ?? ""}`;

const comparable = (document: TraceDocument) => {
  const headingOf = new Map(document.sections.map((s) => [s.uid, s.heading]));

  return {
    title: document.title,
    description: document.description,
    sections: document.sections.map(({ heading, ordinal }) => ({
      heading,
      ordinal,
    })),
    statements: document.statements.map((statement) => ({
      ordinal: statement.ordinal,
      text: statement.text,
      kind: statement.kind,
      testability: statement.testability,
      section: headingOf.get(statement.sectionUid ?? ""),
      state: statement.state,
      violated: statement.violated,
      links: statement.links.map(linkKey).sort(),
    })),
    coverage: document.coverage,
  };
};

const deleteRepoNodes = makeDeleteRepoNodes(client, [
  { alias: "specs", type: "Spec" },
  { alias: "statements", type: "Statement" },
  { alias: "criteria", type: "AcceptanceCriterion" },
  { alias: "adrs", type: "ADR" },
  { alias: "testchunks", type: "TestChunk" },
  { alias: "codechunks", type: "CodeChunk" },
  { alias: "testsuites", type: "TestSuite" },
  { alias: "blocks", type: "Block" },
  { alias: "features", type: "Feature" },
  { alias: "root", type: "Repo", field: "xid" },
]);

async function deleteSections(): Promise<void> {
  const txn = client.newTxn();

  try {
    const res = await txn.queryWithVars(
      `query q($repo: string) { s(func: eq(Spec.repo, $repo)) { Spec.sections { uid } } }`,
      { $repo: repo },
    );
    const { s: specs = [] } = res.data as {
      s?: Array<{ "Spec.sections"?: Array<{ uid: string }> }>;
    };
    const uids = specs.flatMap((spec) => spec["Spec.sections"] ?? []);

    await txn.mutate({
      deleteNquads: uids.map(({ uid }) => `<${uid}> * * .`).join("\n"),
      commitNow: uids.length > 0,
    });
  } finally {
    await txn.discard().catch(() => {});
  }
}

const reachable = await dgraphReachable();

describe.skipIf(!reachable)("mirroredTraceDocument against the graph", () => {
  afterAll(async () => {
    await deleteSections().catch(() => {});
    await deleteRepoNodes(repo);
  });

  it(
    "derives from the mirrored doc text and the test report the same title, sections, statements, links, pass or fail and coverage the graph answers for three specs of re-cinq/lore",
    { timeout: 240_000 },
    async () => {
      await projectIntoGraph();
      const graph = await Promise.all(
        SPECS.map((path) => fetchTraceDocument(repo, path, client)),
      );

      expect(SPECS.map((path) => comparable(fromMirror(path)))).toEqual(
        graph.map(comparable),
      );
    },
  );
});
