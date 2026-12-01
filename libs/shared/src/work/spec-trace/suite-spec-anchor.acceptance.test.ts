import { enforceTrue } from "../../lib/enforce.js";
import { describe, expect, it } from "vitest";
import type {
  DgraphClientPort,
  DgraphTxn,
} from "../../outbound/memory-store.js";
import { upsertByXid } from "../../outbound/spec-trace/dgraph-upsert.js";
import { mainScope } from "../../domain/spec-trace/trace-scope.js";
import { ingestTestReport, type TestReport } from "./ingest-test-report.js";

const REPO = "re-cinq/lore";
const SPEC_PATH = "specs/auth/spec.md";
const TEST_FILE = "src/auth.test.ts";

describe("TestSuite.spec anchor resolution acceptance", () => {
  it("links TestSuite.spec to the Spec node when a suite name is a repo-relative spec path", async () => {
    const graph = inMemoryGraph();
    const specUid = await seedSpec(graph.port, SPEC_PATH);
    const report: TestReport = {
      tests: [
        {
          id: `${TEST_FILE}::${SPEC_PATH} > token issuance > issues tokens`,
          name: `${SPEC_PATH} > token issuance > issues tokens`,
          file: TEST_FILE,
          suite: [SPEC_PATH, "token issuance"],
        },
      ],
      results: [],
    };

    await ingestTestReport(graph.port, mainScope(REPO), report);

    const outerSuite = suiteNode(graph, `${REPO}|${TEST_FILE}|${SPEC_PATH}`);
    const innerSuite = suiteNode(
      graph,
      `${REPO}|${TEST_FILE}|${SPEC_PATH}>token issuance`,
    );

    expect(edgeTargets(outerSuite, "TestSuite.spec")).toEqual([specUid]);
    expect(edgeTargets(innerSuite, "TestSuite.parent")).toEqual([
      outerSuite?.uid,
    ]);
    expect(edgeTargets(innerSuite, "TestSuite.spec")).toEqual([]);
  });

  it("links TestSuite.spec to the Spec node when a suite name is a path#ordinal spec anchor", async () => {
    const graph = inMemoryGraph();
    const specUid = await seedSpec(graph.port, SPEC_PATH);
    const anchor = `${SPEC_PATH}#14`;
    const report: TestReport = {
      tests: [
        {
          id: `${TEST_FILE}::${anchor} > rejects expired tokens`,
          name: `${anchor} > rejects expired tokens`,
          file: TEST_FILE,
          suite: [anchor],
        },
      ],
      results: [],
    };

    await ingestTestReport(graph.port, mainScope(REPO), report);

    const suite = suiteNode(graph, `${REPO}|${TEST_FILE}|${anchor}`);

    expect(edgeTargets(suite, "TestSuite.spec")).toEqual([specUid]);
  });

  it("backfills a missing TestSuite.spec on ingest and skips re-upserting TestSuite once unchanged", async () => {
    const graph = inMemoryGraph();
    const specUid = await seedSpec(graph.port, SPEC_PATH);

    await upsertByXid(
      graph.port,
      "TestSuite",
      `${REPO}|${TEST_FILE}|${SPEC_PATH}`,
      {
        "TestSuite.repo": REPO,
        "TestSuite.name": SPEC_PATH,
        "TestSuite.file_path": TEST_FILE,
      },
    );

    const report: TestReport = {
      tests: [
        {
          id: `${TEST_FILE}::${SPEC_PATH} > issues tokens`,
          name: `${SPEC_PATH} > issues tokens`,
          file: TEST_FILE,
          suite: [SPEC_PATH],
        },
      ],
      results: [],
    };

    await ingestTestReport(graph.port, mainScope(REPO), report);

    const suiteAfterFirst = suiteNode(
      graph,
      `${REPO}|${TEST_FILE}|${SPEC_PATH}`,
    );

    expect(edgeTargets(suiteAfterFirst, "TestSuite.spec")).toEqual([specUid]);

    const queriesBeforeSecond = graph.store.queries.length;

    await ingestTestReport(graph.port, mainScope(REPO), report);

    const queriesOnSecond = graph.store.queries.slice(queriesBeforeSecond);
    const suiteAfterSecond = suiteNode(
      graph,
      `${REPO}|${TEST_FILE}|${SPEC_PATH}`,
    );

    expect(suiteUpsertCount(queriesOnSecond)).toBe(0);
    expect(edgeTargets(suiteAfterSecond, "TestSuite.spec")).toEqual([specUid]);
  });
});

describe("TestSuite.spec anchor resolution refusals", () => {
  it("does not link or create a Spec for a suite name whose path climbs out of the repo", async () => {
    const graph = inMemoryGraph();
    const climbing = "../acme/other/specs/auth/spec.md";

    await ingestTestReport(
      graph.port,
      mainScope(REPO),
      reportWithSuite(climbing),
    );

    const suite = suiteNode(graph, `${REPO}|${TEST_FILE}|${climbing}`);

    expect(suite?.fields).toMatchObject({ "TestSuite.name": climbing });
    expect(edgeTargets(suite, "TestSuite.spec")).toEqual([]);
    expect(specNodeCount(graph)).toBe(0);
  });

  it("does not link or create a Spec for a suite name that is an absolute path", async () => {
    const graph = inMemoryGraph();
    const absolute = "/etc/specs/auth/spec.md";

    await ingestTestReport(
      graph.port,
      mainScope(REPO),
      reportWithSuite(absolute),
    );

    const suite = suiteNode(graph, `${REPO}|${TEST_FILE}|${absolute}`);

    expect(suite?.fields).toMatchObject({ "TestSuite.name": absolute });
    expect(edgeTargets(suite, "TestSuite.spec")).toEqual([]);
    expect(specNodeCount(graph)).toBe(0);
  });

  it("does not let a main-scope suite name reach a branch overlay's Spec through an xid separator", async () => {
    const graph = inMemoryGraph();
    const overlayKey = `${REPO}|branch:feat`;
    const overlaySpecUid = await upsertByXid(
      graph.port,
      "Spec",
      `${overlayKey}|${SPEC_PATH}`,
      { "Spec.repo": overlayKey, "Spec.file_path": SPEC_PATH },
    );
    const smuggled = `branch:feat|${SPEC_PATH}`;

    await ingestTestReport(
      graph.port,
      mainScope(REPO),
      reportWithSuite(smuggled),
    );

    const suite = suiteNode(graph, `${REPO}|${TEST_FILE}|${smuggled}`);

    expect(edgeTargets(suite, "TestSuite.spec")).not.toContain(overlaySpecUid);
    expect(graph.store.nodes.get(overlaySpecUid)?.fields["Spec.repo"]).toBe(
      overlayKey,
    );
  });

  it("rejects the ingest and writes no TestSuite when the Spec upsert errors", async () => {
    const graph = inMemoryGraph();
    const failing = failingSpecWrites(graph.port);

    await expect(
      ingestTestReport(failing, mainScope(REPO), reportWithSuite(SPEC_PATH)),
    ).rejects.toThrow("dgraph unavailable");

    expect(suiteNode(graph, `${REPO}|${TEST_FILE}|${SPEC_PATH}`)).toBe(
      undefined,
    );
  });
});

function reportWithSuite(suiteName: string): TestReport {
  return {
    tests: [
      {
        id: `${TEST_FILE}::${suiteName} > issues tokens`,
        name: `${suiteName} > issues tokens`,
        file: TEST_FILE,
        suite: [suiteName],
      },
    ],
    results: [],
  };
}

function specNodeCount(graph: InMemoryGraph): number {
  return [...graph.store.nodes.values()].filter((node) => node.type === "Spec")
    .length;
}

function failingSpecWrites(port: DgraphClientPort): DgraphClientPort {
  return {
    newTxn: () => {
      const txn = port.newTxn();

      return {
        ...txn,
        mutate: async (request) => {
          const json = request.setJson as Row | undefined;

          enforceTrue(
            json?.["dgraph.type"] !== "Spec",
            Error,
            "dgraph unavailable",
          );

          return txn.mutate(request);
        },
      };
    },
  };
}

async function seedSpec(
  dgraph: DgraphClientPort,
  filePath: string,
): Promise<string> {
  return upsertByXid(dgraph, "Spec", `${REPO}|${filePath}`, {
    "Spec.repo": REPO,
    "Spec.file_path": filePath,
  });
}

function suiteNode(
  graph: InMemoryGraph,
  xid: string,
): (GraphNode & { uid: string }) | undefined {
  const uid = graph.store.uidByKey.get(`TestSuite|${xid}`);

  if (uid === undefined) {
    return undefined;
  }
  const node = graph.store.nodes.get(uid);

  return node ? { ...node, uid } : undefined;
}

function edgeTargets(node: GraphNode | undefined, predicate: string): string[] {
  return [...(node?.edges.get(predicate)?.keys() ?? [])];
}

function suiteUpsertCount(queries: string[]): number {
  return queries.filter((query) =>
    /found\(func: eq\(TestSuite\.xid/.test(query),
  ).length;
}

type Row = Record<string, unknown>;

interface GraphNode {
  type: string;
  fields: Row;
  edges: Map<string, Set<string>>;
}

interface GraphStore {
  nodes: Map<string, GraphNode>;
  uidByKey: Map<string, string>;
  queries: string[];
  next: number;
}

interface InMemoryGraph {
  port: DgraphClientPort;
  store: GraphStore;
}

function inMemoryGraph(): InMemoryGraph {
  const store: GraphStore = {
    nodes: new Map(),
    uidByKey: new Map(),
    queries: [],
    next: 1,
  };
  const txn: DgraphTxn = {
    queryWithVars: async (query, vars) => {
      store.queries.push(query);

      return { data: answerQuery(store, query, vars) };
    },
    mutate: async (request) => ({
      data: { uids: applyMutation(store, request) },
    }),
    discard: async () => {},
  };

  return { port: { newTxn: () => txn }, store };
}

function answerQuery(
  store: GraphStore,
  query: string,
  vars: Record<string, string>,
): Record<string, Row[]> {
  const xidLookup = /(\w+)\(func:\s*eq\((\w+)\.xid,\s*\$xid\)/.exec(query);

  if (xidLookup) {
    return lookupByXid(store, xidLookup[1], xidLookup[2], vars["$xid"]);
  }

  if (/^\{\s*(holders|chunks)\(func:/.test(query)) {
    return storedLayerAnswer(store, query);
  }

  return {};
}

function lookupByXid(
  store: GraphStore,
  alias: string,
  nodeType: string,
  xid: string | undefined,
): Record<string, Row[]> {
  const uid = store.uidByKey.get(`${nodeType}|${xid ?? ""}`);
  const exists = uid !== undefined && store.nodes.has(uid);

  return { [alias]: exists ? [{ uid }] : [] };
}

function storedLayerAnswer(
  store: GraphStore,
  query: string,
): Record<string, Row[]> {
  const suites = nodesMatchingXids(store, query, "TestSuite", "suites");
  const chunks = nodesMatchingXids(store, query, "TestChunk", "chunks");
  const specAlias = requestedSpecAlias(query);

  return {
    holders: [],
    chunks: chunks.map(([uid, node]) => chunkRow(uid, node)),
    suites: suites.map(([uid, node]) => suiteRow(uid, node, specAlias)),
    coverage: [],
    sources: [],
  };
}

function requestedSpecAlias(query: string): string | undefined {
  const match = /(?:(\w+):\s*)?TestSuite\.spec\b/.exec(query);

  if (!match) {
    return undefined;
  }

  return match[1] ?? "TestSuite.spec";
}

function nodesMatchingXids(
  store: GraphStore,
  query: string,
  type: string,
  block: string,
): [string, GraphNode][] {
  const xids = listInBlock(query, block, `${type}.xid`);

  return [...store.nodes].filter(
    ([, node]) =>
      node.type === type && xids.includes(String(node.fields[`${type}.xid`])),
  );
}

const JSON_LIST = /(\[(?:"(?:[^"\\]|\\.)*"(?:, )?)*\])/.source;

function listInBlock(
  query: string,
  block: string,
  predicate: string,
): string[] {
  const pattern = new RegExp(
    `${block}\\(func: eq\\(${predicate.replace(".", "\\.")}, ${JSON_LIST}\\)`,
  );
  const match = pattern.exec(query)?.[1];

  return match ? (JSON.parse(match) as string[]) : [];
}

function chunkRow(uid: string, node: GraphNode): Row {
  return {
    uid,
    xid: node.fields["TestChunk.xid"],
    repo: node.fields["TestChunk.repo"],
    name: node.fields["TestChunk.test_name"],
    file: node.fields["TestChunk.file_path"],
    start: node.fields["TestChunk.start_line"],
    end: node.fields["TestChunk.end_line"],
    suite: firstTarget(node, "TestChunk.suite"),
    coverage: [],
  };
}

function suiteRow(
  uid: string,
  node: GraphNode,
  specAlias: string | undefined,
): Row {
  return {
    uid,
    xid: node.fields["TestSuite.xid"],
    repo: node.fields["TestSuite.repo"],
    name: node.fields["TestSuite.name"],
    file: node.fields["TestSuite.file_path"],
    parent: firstTarget(node, "TestSuite.parent"),
    ...(specAlias ? { [specAlias]: firstTarget(node, "TestSuite.spec") } : {}),
  };
}

function firstTarget(
  node: GraphNode,
  predicate: string,
): { uid: string } | undefined {
  const target = [...(node.edges.get(predicate) ?? [])][0];

  return target ? { uid: target } : undefined;
}

function applyMutation(
  store: GraphStore,
  request: { setJson?: unknown; deleteNquads?: string },
): Record<string, string> {
  const uids = request.setJson
    ? applySetJson(store, request.setJson as Row)
    : {};

  applyDeletes(store, request.deleteNquads);

  return uids;
}

function applySetJson(store: GraphStore, json: Row): Record<string, string> {
  const { uid, ...fields } = json;
  const label = String(uid);
  const isBlank = label.startsWith("_:");
  const target = isBlank ? createNode(store, fields) : label;
  const node = store.nodes.get(target);

  for (const [predicate, value] of Object.entries(fields)) {
    setPredicate(node, predicate, value);
  }

  return isBlank ? { [label.slice(2)]: target } : {};
}

function createNode(store: GraphStore, fields: Row): string {
  const type = String(fields["dgraph.type"]);
  const uid = `0x${(store.next++).toString(16)}`;

  store.nodes.set(uid, { type, fields: {}, edges: new Map() });
  store.uidByKey.set(`${type}|${String(fields[`${type}.xid`])}`, uid);

  return uid;
}

function setPredicate(
  node: GraphNode | undefined,
  predicate: string,
  value: unknown,
): void {
  if (node === undefined || value === undefined) {
    return;
  }
  const targets = edgeTargetUids(value);

  if (targets === undefined) {
    node.fields[predicate] = value;

    return;
  }
  const edge = node.edges.get(predicate) ?? new Set<string>();

  for (const target of targets) {
    edge.add(target);
  }
  node.edges.set(predicate, edge);
}

function edgeTargetUids(value: unknown): string[] | undefined {
  const list = Array.isArray(value) ? value : [value];

  return list.length > 0 && list.every(isUidTarget)
    ? list.map((target) => target.uid)
    : undefined;
}

function isUidTarget(candidate: unknown): candidate is { uid: string } {
  if (candidate === null || typeof candidate !== "object") {
    return false;
  }

  return "uid" in candidate && typeof candidate.uid === "string";
}

function applyDeletes(
  store: GraphStore,
  deleteNquads: string | undefined,
): void {
  const lines = (deleteNquads ?? "")
    .split("\n")
    .filter((line) => line.length > 0);

  for (const line of lines) {
    const [, uid = "", predicate = ""] =
      /<([^>]+)> (\*|<[^>]+>) \*/.exec(line) ?? [];

    deletePredicateFromNode(store, uid, predicate);
  }
}

function deletePredicateFromNode(
  store: GraphStore,
  uid: string,
  predicate: string,
): void {
  if (predicate === "*") {
    store.nodes.delete(uid);

    return;
  }
  store.nodes.get(uid)?.edges.delete(predicate.slice(1, -1));
}
