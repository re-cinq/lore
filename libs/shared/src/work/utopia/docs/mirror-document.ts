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
  docEdgeSet,
  docEdgeSetKey,
} from "../../../domain/utopia/docs/doc-edges.js";
import {
  leftOutOfItems,
  NO_EDGE_PHASES,
  type EdgePhases,
} from "../../../domain/utopia/edges/edge-phases.js";
import {
  edgePlanOf,
  NO_EDGE_PLAN,
  type EdgePlan,
} from "../../../domain/utopia/edges/edge-plan.js";
import type { EdgeRelation } from "../../../domain/utopia/edges/edge-assumptions.js";
import {
  docPhasesOf,
  OVERTAKEN_ITEMS,
  pushedUnder,
  recordPhases,
  writtenPhasesOf,
} from "./doc-phases-ledger.js";

export { sequenceOrderKey } from "./doc-edge-order.js";
import {
  deleteDocEdges,
  writeDocEdges,
  type DocEdgeWrite,
} from "./doc-edge-write.js";
import {
  edgeSetsSettled,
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
  /** On a ledger a write lock holds: the phases the repository's states stand at now, read under its edge-state lock held shared until the lock is let go, so no state changes while the write runs (specs/utopia-graph-mirror FR22.1). */
  edgePhases?(): Promise<EdgePhases>;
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
  /** The order key of a push from a sequence every process shares (`sequenceOrderKey`). Absent, or answering none, the push has no key: it is never held back and records none, so the last writer wins. */
  pushOrder?(): Promise<string | undefined>;
  /** Told of a push whose set write its lock held back, as a push that drew a later number wrote the set: the document, the key it held and the key recorded. */
  heldBack?(path: string, held: string, recorded: string): void;
  /** The document's write lock for its edge set, which an ingest and a backfill of the same document share; each request passes its check first, and the set keys are recorded through the ledger the lock holds. Absent, the set is written without one. */
  withDocEdgeWrite?<Result>(
    path: string,
    write: (
      beforePush?: () => Promise<void>,
      ledger?: PushedItemLedger,
    ) => Promise<Result>,
  ): Promise<Result>;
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
  const order = await targets.pushOrder?.();
  const text = await pushText(targets, input);
  const seen = {
    order,
    options,
    previous: await targets.ledger.pushedFor(input.path),
    phases: docPhasesOf(targets.edges),
  };

  if (await keptByBackfill(targets, input.path, seen)) {
    return text;
  }

  return combineOutcomes(text, await pushUnderPhases(targets, input, seen));
}

/** The document's text, and its listing once the text landed. */
async function pushText(
  targets: DocTargets,
  input: DocStatementsInput,
): Promise<MirrorOutcome> {
  const text = await pushDocuments(targets.text, [docDocument(input)]);

  if (text.failed.length === 0) {
    await targets.listing?.list(input.path, docListingOf(input));
  }

  return text;
}

/** A backfill keeps a document as pushed when the ledger holds its statements, it was last written under the phases in force, and no set of it is still open. */
async function keptByBackfill(
  targets: DocTargets,
  path: string,
  seen: { options: DocMirrorOptions; previous: string[]; phases: string },
): Promise<boolean> {
  return (
    seen.options.skipMirroredStatements === true &&
    keptAsPushed(seen.previous) &&
    (await pushedUnder(targets, path, seen.phases)) &&
    edgeSetsSettled(targets.ledger, docEdgeSetKey(path))
  );
}

/** The document's items and set, and, once both landed, the phases they were written under ({@link writtenPhasesOf}), recorded under the set's write lock through the ledger it holds, so a later push's record is never overwritten by this one's. */
async function pushUnderPhases(
  targets: DocTargets,
  input: DocStatementsInput,
  { previous, order }: { previous: string[]; order: string | undefined },
): Promise<MirrorOutcome> {
  const phases = targets.edges?.phases ?? NO_EDGE_PHASES;
  const write = {
    began: order,
    landed: (read: EdgePhases, ledger: PushedItemLedger) =>
      recordPhases({ ledger }, input.path, writtenPhasesOf(phases, read)),
    overtakenAfterItems: (ledger: PushedItemLedger) =>
      recordPhases({ ledger }, input.path, OVERTAKEN_ITEMS),
  };

  return pushStatements(targets, input, previous, write);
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
  write: AfterItems,
): Promise<MirrorOutcome> {
  const testSources = await readTestSources(targets.statements, input);
  const read = { ...input, testSources };
  const current = statementItems(read, leftOutWith(targets.edges));
  const outcome = await pushAndSettle(targets, input.path, current, previous);

  return combineOutcomes(
    outcome,
    await writeDocEdges(targets, input.path, {
      planOf: (edges) => docPlan(edges, read),
      ...(outcome.failed.length === 0 ? write : { began: write.began }),
    }),
  );
}

/** The order key of a push, and what its set's write lock records once its items landed. */
type AfterItems = Pick<
  DocEdgeWrite,
  "began" | "landed" | "overtakenAfterItems"
>;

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
function docPlan(edges: EdgeWriterDeps, input: DocStatementsInput): EdgePlan {
  const set = docEdgeSet(input, edges.phases);

  return set.edges.length === 0
    ? NO_EDGE_PLAN
    : edgePlanOf([set], edges.limits);
}

/** A relation in either phase leaves the items; a set over one request is split, so none stays behind. */
function leftOutWith(edges: EdgeWriterDeps | undefined) {
  return (relation: EdgeRelation) =>
    edges !== undefined && leftOutOfItems(edges.phases, relation);
}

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
    await deleteDocEdges(targets, path),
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
