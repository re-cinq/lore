// spec-traceability-graph — force-graph + spec-ring projections read from Dgraph via the Project facade; relocated from web-ui/src/lib/spec-graph.ts.
import type { DgraphClientPort } from "./deps.js";
import { withTxn } from "./dgraph-upsert.js";
import {
  flattenSpecGraph,
  specLabel,
  adrLabel,
  type GraphResult,
} from "./spec-graph-flatten.js";

export { flattenSpecGraph, specLabel, adrLabel };

export type SpecGraphNodeType =
  | "Feature"
  | "Spec"
  | "Section"
  | "Statement"
  | "AcceptanceCriterion"
  | "TestChunk"
  | "CodeChunk"
  | "File"
  | "ADR";

export interface SpecGraphNode {
  id: string;
  type: SpecGraphNodeType;
  label: string;
  path?: string;
  line?: number;
  endLine?: number;
  detail?: string;
  /** A statement's or criterion's place among its document's statements, the first being 0; the comparison of the two stores orders statements with the same words by it. */
  ordinal?: number;
  /** A statement's or criterion's place among its document's statements with the same words, 1 for the first, given only where those words recur and only by a graph derived from the whole documents. */
  rank?: number;
}

export interface SpecGraphLink {
  source: string;
  target: string;
  kind:
    | "in_feature"
    | "in_spec"
    | "in_section"
    | "has_statement"
    | "validated_by"
    | "implemented_by"
    | "covers"
    | "decided_by";
}
export interface SpecGraph {
  nodes: SpecGraphNode[];
  links: SpecGraphLink[];
}

const GRAPH_DQL = `query specGraph($repo: string) {
  q(func: eq(Spec.repo, $repo)) {
    uid
    Spec.file_path
    feature: Spec.feature { uid Feature.path }
    stmts: ~Statement.spec @filter(has(Statement.validated_by) OR has(Statement.implemented_by) OR has(Statement.decided_by)) {
      uid
      Statement.text
      Statement.ordinal
      vb: Statement.validated_by {
        uid TestChunk.file_path TestChunk.test_name TestChunk.start_line TestChunk.end_line
      }
      ib: Statement.implemented_by { uid CodeChunk.file_path CodeChunk.start_line }
      db: Statement.decided_by { uid ADR.file_path ADR.number }
    }
    acs: ~AcceptanceCriterion.spec @filter(has(AcceptanceCriterion.validated_by) OR has(AcceptanceCriterion.implemented_by) OR has(AcceptanceCriterion.decided_by)) {
      uid
      AcceptanceCriterion.text
      AcceptanceCriterion.ordinal
      vb: AcceptanceCriterion.validated_by {
        uid TestChunk.file_path TestChunk.test_name TestChunk.start_line TestChunk.end_line
      }
      ib: AcceptanceCriterion.implemented_by { uid CodeChunk.file_path CodeChunk.start_line }
      db: AcceptanceCriterion.decided_by { uid ADR.file_path ADR.number }
    }
  }
  tests(func: eq(TestChunk.repo, $repo)) @filter(has(TestChunk.coverage)) {
    uid TestChunk.file_path TestChunk.test_name TestChunk.start_line TestChunk.end_line
    cov: TestChunk.coverage { covers: Coverage.covers @facets(ranges) { uid File.path } }
  }
}`;

const SCOPED_GRAPH_DQL = `query specGraph($repo: string, $fp: string) {
  q(func: eq(Spec.file_path, $fp)) @filter(eq(Spec.repo, $repo)) {
    uid
    Spec.file_path
    feature: Spec.feature { uid Feature.path }
    stmts: ~Statement.spec @filter(has(Statement.validated_by) OR has(Statement.implemented_by) OR has(Statement.decided_by)) {
      uid
      Statement.text
      Statement.ordinal
      vb: Statement.validated_by {
        uid TestChunk.file_path TestChunk.test_name TestChunk.start_line TestChunk.end_line
        T as uid
      }
      ib: Statement.implemented_by { uid CodeChunk.file_path CodeChunk.start_line }
      db: Statement.decided_by { uid ADR.file_path ADR.number }
    }
    acs: ~AcceptanceCriterion.spec @filter(has(AcceptanceCriterion.validated_by) OR has(AcceptanceCriterion.implemented_by) OR has(AcceptanceCriterion.decided_by)) {
      uid
      AcceptanceCriterion.text
      AcceptanceCriterion.ordinal
      vb: AcceptanceCriterion.validated_by {
        uid TestChunk.file_path TestChunk.test_name TestChunk.start_line TestChunk.end_line
        TA as uid
      }
      ib: AcceptanceCriterion.implemented_by { uid CodeChunk.file_path CodeChunk.start_line }
      db: AcceptanceCriterion.decided_by { uid ADR.file_path ADR.number }
    }
  }
  tests(func: uid(T, TA)) @filter(has(TestChunk.coverage)) {
    uid TestChunk.file_path TestChunk.test_name TestChunk.start_line TestChunk.end_line
    cov: TestChunk.coverage { covers: Coverage.covers @facets(ranges) { uid File.path } }
  }
}`;

/** Reads a repo's spec force-graph (Specs + linked Statements + their test/code/ADR targets), scoped to `filePath` when given, plus the covered tests no spec links when unscoped. */
export async function fetchSpecGraph(
  repo: string,
  dgraph: DgraphClientPort,
  filePath?: string,
): Promise<SpecGraph> {
  const graph = await withTxn(dgraph, async (txn) => {
    const res = filePath
      ? await txn.queryWithVars(SCOPED_GRAPH_DQL, {
          $repo: repo,
          $fp: filePath,
        })
      : await txn.queryWithVars(GRAPH_DQL, { $repo: repo });

    return res.data as GraphResult;
  });

  return flattenSpecGraph(graph);
}

export interface RingSection {
  uid: string;
  heading: string;
  total: number;
  tested: number;
}
export interface RingStatement {
  uid: string;
  sectionUid: string;
  tested: boolean;
  text: string;
  /** The statement's place among its document's statements, the first being 0; the comparison of the two stores orders statements with the same words by it. */
  ordinal?: number;
}
export interface SpecRing {
  sections: RingSection[];
  statements: RingStatement[];
}

export const UNGROUPED_SECTION = "__ungrouped__";

export interface RingResult {
  q?: Array<{
    uid: string;
    sections?: Array<{ uid: string; "Section.heading"?: string }>;
    stmts?: Array<{
      uid: string;
      v?: number;
      "Statement.text"?: string;
      "Statement.ordinal"?: number;
      sec?: { uid: string };
    }>;
  }>;
}

const RING_DQL = `query ring($xid: string) {
  q(func: eq(Spec.xid, $xid)) {
    uid
    sections: Spec.sections { uid Section.heading }
    stmts: ~Statement.spec { uid v: count(Statement.validated_by) Statement.text Statement.ordinal sec: Statement.section { uid } }
  }
}`;

/** Reads one spec's two-ring structure (sections + per-statement coverage) for graph expansion. */
export async function fetchSpecRing(
  repo: string,
  specPath: string,
  dgraph: DgraphClientPort,
): Promise<SpecRing> {
  const graph = await withTxn(dgraph, async (txn) => {
    const res = await txn.queryWithVars(RING_DQL, {
      $xid: `${repo}|${specPath}`,
    });

    return res.data as RingResult;
  });

  return flattenSpecRing(graph);
}

/** Pure: a spec's two-ring structure — sections (inner) + per-statement coverage (outer). */
export function flattenSpecRing(graph: RingResult): SpecRing {
  const spec = graph.q?.[0];

  if (!spec) {
    return { sections: [], statements: [] };
  }
  const { byUid, order } = indexRingSections(spec.sections);
  const ungrouped: RingSection = {
    uid: UNGROUPED_SECTION,
    heading: "(ungrouped)",
    total: 0,
    tested: 0,
  };
  const statements = flattenRingStatements(spec.stmts, byUid, ungrouped);
  const sections = order.map((u) => byUid.get(u)!);

  if (ungrouped.total > 0) {
    sections.push(ungrouped);
  }

  return { sections, statements };
}

function indexRingSections(
  sections: NonNullable<RingResult["q"]>[number]["sections"],
): {
  byUid: Map<string, RingSection>;
  order: string[];
} {
  const byUid = new Map<string, RingSection>();
  const order: string[] = [];

  for (const sec of sections ?? []) {
    byUid.set(sec.uid, {
      uid: sec.uid,
      heading: sec["Section.heading"] ?? "(section)",
      total: 0,
      tested: 0,
    });
    order.push(sec.uid);
  }

  return { byUid, order };
}

function flattenRingStatements(
  stmts: NonNullable<RingResult["q"]>[number]["stmts"],
  byUid: Map<string, RingSection>,
  ungrouped: RingSection,
): RingStatement[] {
  return (stmts ?? []).map((st) => {
    const owner = resolveRingOwner(st.sec?.uid, byUid, ungrouped);
    const tested = (st.v ?? 0) > 0;

    tallyRingOwner(owner, st.v ?? 0);

    const ordinal = st["Statement.ordinal"];

    return {
      uid: st.uid,
      sectionUid: owner.uid,
      tested,
      text: (st["Statement.text"] ?? "").trim(),
      ...(ordinal === undefined ? {} : { ordinal }),
    };
  });
}

function resolveRingOwner(
  secUid: string | undefined,
  byUid: Map<string, RingSection>,
  ungrouped: RingSection,
): RingSection {
  return (secUid && byUid.get(secUid)) || ungrouped;
}

function tallyRingOwner(owner: RingSection, validatingLinks: number): void {
  owner.total += 1;

  if (validatingLinks > 0) {
    owner.tested += 1;
  }
}
