// Mirrors one spec, ADR or other markdown document into the repo's Utopia knowledge base: the whole file as a text document in the `docs` source, and its statements, with the tests and source files they name, as items in the `test-coverage` source, each pushed four at a time and counted. A statement gone from the document is tombstoned and swept, so its facts leave the graph with it.

import {
  statementItems,
  testPathsToRead,
  type DocStatementsInput,
  type MirroredDocKind,
} from "../../../domain/utopia/docs/doc-statements.js";
import {
  docStatusPill,
  type DocStatusPill,
} from "../../../domain/spec-status.js";
import {
  docDocument,
  docTombstone,
} from "../../../domain/utopia/docs/doc-text.js";
import {
  staleItemTombstones,
  tombstone,
  type StatementItem,
} from "../../../domain/utopia/statements.js";
import { isPositionalItemId } from "../../../domain/utopia/names.js";
import { mapWithLimit } from "../../../lib/concurrency/map-with-limit.js";
import {
  selectPruneCandidates,
  type PruneSelection,
} from "../../spec-trace/prune-removed-docs.js";
import {
  DOC_RELATIONS,
  docEdgeSet,
  docEdgeSetKey,
} from "../../../domain/utopia/docs/doc-edges.js";
import { leftOutOfItems } from "../../../domain/utopia/edges/edge-phases.js";
import {
  edgePlanOf,
  NO_EDGE_PLAN,
  type EdgePlan,
} from "../../../domain/utopia/edges/edge-plan.js";
import type { EdgeRelation } from "../../../domain/utopia/edges/edge-assumptions.js";
import {
  writeEdgeSets,
  type EdgeWriterDeps,
} from "../edges/write-edge-sets.js";
import {
  CONCURRENCY,
  combineOutcomes,
  pushDocuments,
  pushItems,
  type DocumentMirrorDeps,
  type MirrorDeps,
  type MirrorOutcome,
} from "../push-items.js";

/** The statements' pushes, and where a link whose label is no title reads its test file at the commit; without it such a link names no test. */
export interface DocMirrorDeps extends MirrorDeps {
  readTest?(path: string, commit: string): Promise<string | null>;
}

/** The statement item ids last pushed for each document path. */
export interface PushedItemLedger {
  pushedFor(path: string): Promise<string[]>;
  record(path: string, externalIds: string[]): Promise<void>;
  withTestFileWrite?<Result>(
    key: string,
    write: (
      ledger: PushedItemLedger,
      beforePush: () => Promise<void>,
    ) => Promise<Result>,
  ): Promise<Result>;
  /** A test mirror can record the coverage that actually landed with its item ids. */
  recordItems?(path: string, items: readonly StatementItem[]): Promise<void>;
}

/** What Lore records of a mirrored document for the lists of documents to read: its kind and its status pill. */
export interface DocListing {
  kind: MirroredDocKind;
  status: DocStatusPill | null;
}

/** Lore's list of the documents whose text the docs source holds; a deleted document is listed as null. */
export interface DocListingLedger {
  list(path: string, listing: DocListing | null): Promise<void>;
}

/** Where a document goes: its text to one source, its statements to another. */
export interface DocTargets {
  text: DocumentMirrorDeps;
  statements: DocMirrorDeps;
  ledger: PushedItemLedger;
  /** Lore's own list of mirrored documents; a knowledge layer's write leaves it to its caller. */
  listing?: DocListingLedger;
  /** Utopia only marks a tombstoned item missing; its facts stand until the sources are swept. */
  sweepMissing(): Promise<void>;
  /** Where the document's links go once a relation of theirs is moved to edges (re-cinq/utopia RC-055); absent while every link is a statement. */
  edges?: EdgeWriterDeps;
  /** Where a sweep that failed is recorded as owed, apart from the documents' listing, so a backfill sweeps once more without listing a deleted document again. */
  owedSweep?: OwedSweep;
}

export interface OwedSweep {
  owe(): Promise<void>;
}

export interface DocMirrorOptions {
  /** A backfill's: a document whose statements the ledger already holds keeps them as pushed, since a real edit pushes them through ingest, and a change to how items are built would otherwise re-queue every statement of every repository at once. */
  skipMirroredStatements?: boolean;
}

export async function mirrorDocument(
  targets: DocTargets,
  input: DocStatementsInput,
  options: DocMirrorOptions = {},
): Promise<MirrorOutcome> {
  const text = await pushDocuments(targets.text, [docDocument(input)]);

  if (text.failed.length === 0) {
    await targets.listing?.list(input.path, docListingOf(input));
  }
  const seen = {
    options,
    previous: await targets.ledger.pushedFor(input.path),
    phases: docPhasesOf(targets.edges),
  };

  if (await keptByBackfill(targets, input.path, seen)) {
    return text;
  }

  return combineOutcomes(text, await pushUnderPhases(targets, input, seen));
}

/** A backfill keeps a document as pushed when the ledger holds its statements and it was last written under the phases in force. */
async function keptByBackfill(
  targets: DocTargets,
  path: string,
  seen: { options: DocMirrorOptions; previous: string[]; phases: string },
): Promise<boolean> {
  return (
    seen.options.skipMirroredStatements === true &&
    keptAsPushed(seen.previous) &&
    pushedUnder(targets, path, seen.phases)
  );
}

/** The document's items and set, and, once they landed, the phases they were written under. */
async function pushUnderPhases(
  targets: DocTargets,
  input: DocStatementsInput,
  { previous, phases }: { previous: string[]; phases: string },
): Promise<MirrorOutcome> {
  const statements = await pushStatements(targets, input, previous);

  if (statements.failed.length === 0) {
    await recordPhases(targets, input.path, phases);
  }

  return statements;
}

/** The moved document relations with their phases, as one word; empty while none is moved. */
function docPhasesOf(edges: EdgeWriterDeps | undefined): string {
  return DOC_RELATIONS.flatMap((relation) => {
    const phase = edges?.phases.get(relation);

    return phase ? [`${relation}:${phase}`] : [];
  }).join(",");
}

/** Whether the document was last written under these phases; a document written before any relation moved has no row, which reads as none moved. A backfill keeps a document as pushed only then: after a relation moved, its items still carry the relation and its set is not written. */
async function pushedUnder(
  targets: DocTargets,
  path: string,
  phases: string,
): Promise<boolean> {
  const [recorded = ""] = await targets.ledger.pushedFor(docPhasesKey(path));

  return recorded === phases;
}

/** Records the phases a document was written under; no row is written while none is moved and none was recorded, so a deployment that moves no relation keeps its ledger as it is. */
async function recordPhases(
  targets: DocTargets,
  path: string,
  phases: string,
): Promise<void> {
  if (!(await pushedUnder(targets, path, phases))) {
    await targets.ledger.record(docPhasesKey(path), phases ? [phases] : []);
  }
}

/** The ledger key that holds the phases of the document relations a document's items and set were last written under: a leading `/`, which no repository path starts with. */
function docPhasesKey(path: string): string {
  return `/edge-phases:doc:${path}`;
}

/** A backfill keeps a document's statements as pushed once the ledger holds them under the items' current, statement-keyed ids; ids keyed by position, as items were pushed before 2026-11-26, are pushed again once, which tombstones them and closes their facts. */
function keptAsPushed(previous: string[]): boolean {
  return previous.length > 0 && !previous.some(isPositionalItemId);
}

/** The document's statement items, and a tombstone for every item its last push had and this one has not. */
async function pushStatements(
  targets: DocTargets,
  input: DocStatementsInput,
  previous: string[],
): Promise<MirrorOutcome> {
  const testSources = await readTestSources(targets.statements, input);
  const read = { ...input, testSources };
  const plan = docPlan(targets.edges, read);
  const current = statementItems(read, leftOutWith(targets.edges, plan));
  const outcome = await pushAndSettle(targets, input.path, current, previous);

  return combineOutcomes(
    outcome,
    await writeDocEdges(targets, input.path, plan),
  );
}

/** Pushes the document's items and tombstones the ones it no longer has; the ledger moves on only when every push held. */
async function pushAndSettle(
  targets: DocTargets,
  path: string,
  current: StatementItem[],
  previous: string[],
): Promise<MirrorOutcome> {
  const removed = staleItemTombstones(previous, current);
  const outcome = await pushItems(targets.statements, [...current, ...removed]);

  if (outcome.failed.length === 0) {
    await settleLedger(targets, path, {
      current: current.map((pushed) => pushed.externalId),
      sweep: removed.length > 0,
    });
  }

  return outcome;
}

/** The document's set when one of its relations is written as edges; no set otherwise, and none with no edge in it. */
function docPlan(
  edges: EdgeWriterDeps | undefined,
  input: DocStatementsInput,
): EdgePlan {
  if (!edges) {
    return NO_EDGE_PLAN;
  }
  const set = docEdgeSet(input, edges.phases);

  return set.edges.length === 0
    ? NO_EDGE_PLAN
    : edgePlanOf([set], edges.limits);
}

/** A relation in either phase leaves the items, unless the document's set did not fit one request: then its links stay statements. */
function leftOutWith(edges: EdgeWriterDeps | undefined, plan: EdgePlan) {
  return (relation: EdgeRelation) =>
    edges !== undefined &&
    plan.kept.length === 0 &&
    leftOutOfItems(edges.phases, relation);
}

/** Writes the document's set, or deletes it once it has no edge; nothing while no document relation is moved. */
async function writeDocEdges(
  targets: DocTargets,
  path: string,
  plan: EdgePlan,
): Promise<MirrorOutcome> {
  const { edges } = targets;
  const moved = edges && DOC_RELATIONS.some((r) => edges.phases.has(r));

  return moved
    ? writeEdgeSets(edges, targets.ledger, { key: docEdgeSetKey(path), plan })
    : NOTHING_WRITTEN;
}

const NOTHING_WRITTEN: MirrorOutcome = {
  items: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  failed: [],
};

async function readTestSources(
  deps: DocMirrorDeps,
  input: DocStatementsInput,
): Promise<Map<string, string>> {
  const { readTest } = deps;

  if (!readTest) {
    return new Map();
  }
  const paths = testPathsToRead(input);
  const sources = await mapWithLimit(paths, CONCURRENCY, (path) =>
    readTest(path, input.commit),
  );

  return new Map(
    paths.flatMap((path, index) => {
      const source = sources[index];

      return source === null ? [] : [[path, source] as const];
    }),
  );
}

/** A deleted document's text and every statement item last pushed for it are tombstoned and swept; it leaves the lists as soon as its text is tombstoned, whatever its statements' tombstones answer. */
export async function unmirrorDocument(
  targets: DocTargets,
  path: string,
): Promise<MirrorOutcome> {
  const removed = (await targets.ledger.pushedFor(path)).map(tombstone);
  const text = await pushDocuments(targets.text, [docTombstone(path)]);

  if (text.failed.length === 0) {
    await targets.listing?.list(path, null);
  }
  const outcome = combineOutcomes(
    combineOutcomes(text, await pushItems(targets.statements, removed)),
    await writeDocEdges(targets, path, NO_EDGE_PLAN),
  );

  if (outcome.failed.length === 0) {
    await settleLedger(targets, path, { current: [], sweep: true });
    await recordPhases(targets, path, "");
  }

  return outcome;
}

/** The documents Lore records as mirrored that a complete tree of the repo no longer holds, which a backfill unmirrors: a deleted document whose tombstone failed stays listed, and no ingest comes back for it. An empty tree, or one that leaves out more than 2 documents and more than half of those mirrored (a full ingest's prune fuse), looks like a failed read and is refused, unmirroring none. */
export function vanishedDocuments(
  mirrored: readonly string[],
  tree: readonly string[],
): PruneSelection {
  return selectPruneCandidates([...mirrored], [...tree], () => true);
}

/** A spec or ADR carries the status pill its list shows; any other document has none. */
function docListingOf(
  input: Pick<DocStatementsInput, "kind" | "content">,
): DocListing {
  return {
    kind: input.kind,
    status:
      input.kind === "doc" ? null : docStatusPill(input.content, input.kind),
  };
}

/** Run only once every push landed, so a tombstone that failed is sent again with the document's next push. */
async function settleLedger(
  targets: DocTargets,
  path: string,
  { current, sweep }: { current: string[]; sweep: boolean },
): Promise<void> {
  if (sweep) {
    await sweepOrOwe(targets);
  }
  await targets.ledger.record(path, current);
}

/** A failed sweep is recorded as owed before it fails the mirror: a deleted document without statement items has its text tombstoned and its listing cleared by then, so nothing else is left to find it by. */
async function sweepOrOwe(targets: DocTargets): Promise<void> {
  try {
    await targets.sweepMissing();
  } catch (failure) {
    await targets.owedSweep?.owe();
    throw failure;
  }
}
