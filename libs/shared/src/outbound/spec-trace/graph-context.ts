/** graph-context-assembly — pure, deterministic projection of coupled spec Statements into a ranked (violated > untested > normal), deduplicated, budget-capped context block; the I/O wrapper runs the DQL, this projects its result. */

import type { DgraphClientPort } from "./deps.js";
import { withTxn } from "./dgraph-upsert.js";

export type GraphSignal = "violated" | "untested" | "normal";

export interface GraphContextStatement {
  xid: string;
  /** Where the statement stands in its spec, when the store says so apart from its id: Utopia names a statement by its label or words, Dgraph ends its xid with the ordinal. */
  ordinal?: number;
  specPath: string;
  specTitle: string;
  section?: string;
  statementText: string;
  signal: GraphSignal;
  adrs: { label: string; path: string }[];
  testSelectors: string[];
}

export interface GraphContextBlock {
  statements: GraphContextStatement[];
  adrRefs: string[];
  testSelectors: string[];
  truncated: boolean;
}

interface StmtRow {
  uid: string;
  "Statement.xid"?: string;
  "Statement.ordinal"?: number;
  "Statement.text"?: string;
  "Statement.testability"?: string;
  "Statement.violated"?: boolean;
  spec?: { "Spec.file_path"?: string; "Spec.title"?: string };
  section?: { "Section.heading"?: string };
  vb?: Array<{
    "TestChunk.file_path"?: string;
    "TestChunk.test_name"?: string;
    "TestChunk.start_line"?: number;
  }>;
  db?: Array<{ "ADR.file_path"?: string }>;
}

export interface GraphContextResult {
  q?: StmtRow[];
}

const SIGNAL_RANK: Record<GraphSignal, number> = {
  violated: 0,
  untested: 1,
  normal: 2,
};

/** Default budget cap on ranked statements — a token-budget proxy for the assembled block. */
export const DEFAULT_LIMIT = 12;

interface SpecRow {
  "Spec.file_path"?: string;
  "Spec.title"?: string;
  stmts?: StmtRow[];
}

const GRAPH_CONTEXT_DQL = `query gc($repo: string) {
  q(func: eq(Spec.repo, $repo)) {
    Spec.file_path
    Spec.title
    stmts: ~Statement.spec @filter(has(Statement.validated_by) OR has(Statement.implemented_by) OR has(Statement.decided_by)) {
      uid
      Statement.xid Statement.ordinal Statement.text Statement.testability Statement.violated
      section: Statement.section { Section.heading }
      vb: Statement.validated_by { TestChunk.file_path TestChunk.test_name TestChunk.start_line }
      db: Statement.decided_by { ADR.file_path }
    }
  }
}`;

/** Reads a repo's coupled spec Statements from the graph and projects a ranked context block; degrades to empty when no graph client is wired, so the caller can fall back to the legacy similarity path without branching. */
export async function fetchGraphContext(
  dgraph: DgraphClientPort | null,
  repo: string,
  opts: { limit?: number } = {},
): Promise<GraphContextBlock> {
  if (!dgraph) {
    return { statements: [], adrRefs: [], testSelectors: [], truncated: false };
  }
  const specs = await withTxn(dgraph, async (txn) => {
    const res = await txn.queryWithVars(GRAPH_CONTEXT_DQL, { $repo: repo });

    return (res.data.q ?? []) as SpecRow[];
  });

  return assembleGraphContext({ q: flattenSpecRows(specs) }, opts);
}

/** Lifts the spec's file_path/title onto each of its statement rows for the flat projection. */
function flattenSpecRows(specs: SpecRow[]): StmtRow[] {
  return specs.flatMap((spec) =>
    (spec.stmts ?? []).map((stmt) => ({
      ...stmt,
      spec: {
        "Spec.file_path": spec["Spec.file_path"],
        "Spec.title": spec["Spec.title"],
      },
    })),
  );
}

export function assembleGraphContext(
  graph: GraphContextResult,
  opts: { limit?: number } = {},
): GraphContextBlock {
  const ranked = rankStatements(graph.q ?? []);
  const statements = ranked.slice(0, opts.limit ?? DEFAULT_LIMIT);

  return {
    statements,
    adrRefs: distinct(statements, (s) => s.adrs.map((a) => a.path)),
    testSelectors: distinct(statements, (s) => s.testSelectors),
    truncated: ranked.length > statements.length,
  };
}

/** Statements deduped by xid (first row for an xid wins) and ordered by signal rank. */
function rankStatements(rows: StmtRow[]): GraphContextStatement[] {
  const byXid = new Map<string, GraphContextStatement>();

  for (const row of rows) {
    const stmt = toStatement(row);

    if (!byXid.has(stmt.xid)) {
      byXid.set(stmt.xid, stmt);
    }
  }

  return [...byXid.values()].sort(
    (a, b) => SIGNAL_RANK[a.signal] - SIGNAL_RANK[b.signal],
  );
}

/** Distinct values across statements in first-appearance order. */
function distinct(
  statements: GraphContextStatement[],
  pick: (s: GraphContextStatement) => string[],
): string[] {
  return [...new Set(statements.flatMap(pick))];
}

function toStatement(row: StmtRow): GraphContextStatement {
  const { specPath, specTitle } = specFieldsOf(row);

  const ordinal = row["Statement.ordinal"];

  return {
    xid: row["Statement.xid"] ?? row.uid,
    ...(ordinal === undefined ? {} : { ordinal }),
    specPath,
    specTitle,
    section: row.section?.["Section.heading"],
    statementText: (row["Statement.text"] ?? "").trim(),
    signal: signalOf(row),
    adrs: adrsOf(row),
    testSelectors: testSelectorsOf(row),
  };
}

function specFieldsOf(row: StmtRow): { specPath: string; specTitle: string } {
  return {
    specPath: row.spec?.["Spec.file_path"] ?? "",
    specTitle: row.spec?.["Spec.title"] ?? "",
  };
}

/** The highest-priority condition a statement meets: violated > untested > normal. */
function signalOf(row: StmtRow): GraphSignal {
  if (row["Statement.violated"]) {
    return "violated";
  }

  const tests = row.vb ?? [];

  if (row["Statement.testability"] !== "untestable" && tests.length === 0) {
    return "untested";
  }

  return "normal";
}

function adrsOf(row: StmtRow): GraphContextStatement["adrs"] {
  const seen = new Set<string>();
  const adrs: GraphContextStatement["adrs"] = [];

  for (const a of row.db ?? []) {
    const path = a["ADR.file_path"];

    if (!path || seen.has(path)) {
      continue;
    }
    seen.add(path);
    adrs.push({ label: adrLabel(path), path });
  }

  return adrs;
}

/** "adrs/ADR-016-dark.md" → "ADR-016" (the zero-padded id the path carries); basename otherwise. */
function adrLabel(path: string): string {
  const base = path.split("/").pop() ?? path;

  return base.match(/^ADR-\d+/i)?.[0] ?? base.replace(/\.md$/, "");
}

function testSelectorsOf(row: StmtRow): string[] {
  const seen = new Set<string>();

  for (const t of row.vb ?? []) {
    const path = t["TestChunk.file_path"];

    if (path) {
      seen.add(path);
    }
  }

  return [...seen];
}
