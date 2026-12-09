// What a full ingest delta prunes from Utopia on a deployment with no graph store: the paths Lore's ledger of pushes (`lore.utopia_pushed_items`) records as held that the repository no longer has.

import { errorMessage, selectPruneCandidates } from "@re-cinq/lore-shared";
import { recordUtopiaMirrorFailure } from "@re-cinq/lore-shared/otel/metrics.js";
import type { HeldKind } from "../../../outbound/utopia/pushed-items.js";
import type { IngestDeltaDeps } from "./ingest-delta-deps.js";

/** The part of a delta body the ledger prune reads. */
export interface LedgerPruneDelta {
  kind: string;
  commit: string;
  deleted?: string[];
  present?: string[];
  tracked?: string[];
  force?: boolean;
  seq?: number;
  total?: number;
}

type LedgerReads = Pick<
  IngestDeltaDeps,
  "heldPaths" | "pendingTestTombstones" | "defaultBranchHead"
>;

const HELD_KIND_OF: Record<string, HeldKind> = {
  specs: "spec",
  adrs: "adr",
  code: "code",
  "test-report": "test",
};

/** The held paths of the delta's kind that neither its `present` selection nor its `tracked` list names, plus, for test files, the deleted ones whose tombstones are still owed and that the tree does not hold again; none beyond what `deleted` names already. The shared fuse refuses a set that looks like a bad tree read, which `force` overrides for doc kinds only. A delta whose commit is not the default branch's head prunes nothing; each path it answers is tombstoned only through `tombstoneAtHead` (work/utopia/head-guard.ts). Every case that cannot tell a vanished file from a live one prunes nothing and logs one line. */
export async function ledgerVanished(
  deps: LedgerReads,
  repo: string,
  delta: LedgerPruneDelta,
): Promise<string[]> {
  const tree = treeOf(repo, delta);
  const held = tree && (await ledgerRead(deps, repo, delta.kind));
  const candidates = held ? candidatesIn(repo, delta, held, tree) : [];

  return candidates.length > 0 && (await atHead(deps, repo, delta))
    ? candidates
    : [];
}

/** The tree a full test report names, kept with its last part only when the report's commit is the default branch's head; null whenever {@link ledgerVanished} would prune nothing before reading the ledger. The ledger is read when the part is mirrored ({@link ledgerVanishedFrom}), so a file an earlier part still owed is tombstoned after that part pushed it. */
export async function testTreeAtHead(
  deps: Pick<LedgerReads, "defaultBranchHead">,
  repo: string,
  delta: Omit<LedgerPruneDelta, "kind">,
): Promise<string[] | null> {
  const report = { ...delta, kind: "test-report" };
  const tree = treeOf(repo, report);

  return tree && (await atHead(deps, repo, report)) ? [...tree] : null;
}

/** The test files the ledger holds now, or owes a tombstone, that `tree` leaves out, none `deleted` names already; a ledger that cannot be read throws, so the part stays owed. */
export async function ledgerVanishedFrom(
  deps: Pick<LedgerReads, "heldPaths" | "pendingTestTombstones">,
  repo: string,
  { tree, deleted }: { tree: string[]; deleted?: string[] },
): Promise<string[]> {
  const held = {
    paths: await deps.heldPaths(repo, "test"),
    pending: await deps.pendingTestTombstones(repo),
  };

  return candidatesIn(
    repo,
    { kind: "test-report", commit: "", deleted },
    held,
    new Set(tree),
  );
}

function candidatesIn(
  repo: string,
  delta: LedgerPruneDelta,
  held: { paths: string[]; pending: string[] },
  tree: Set<string>,
): string[] {
  const vanished = vanishedOf(repo, delta, held.paths, tree);
  const owed = held.pending.filter((path) => !tree.has(path));

  return vanished ? beyondDeleted([...vanished, ...owed], delta) : [];
}

/** Each path once, and none `deleted` names already, which the delta tombstones anyway. */
function beyondDeleted(
  paths: string[],
  { deleted = [] }: LedgerPruneDelta,
): string[] {
  return [...new Set(paths)].filter((path) => !deleted.includes(path));
}

/** Every path the delta says the repository still has, or null when it cannot say: a chunk before the last, a delta that is no full ingest, a runner that sends no `tracked` list, or an empty selection, which is what a failed read looks like. */
function treeOf(repo: string, delta: LedgerPruneDelta): Set<string> | null {
  if (!isFullFinalChunk(delta)) {
    return null;
  }
  const doubt = doubtOf(delta);

  if (doubt) {
    console.warn(
      `[ingest-delta] ${delta.kind} ${repo}: the full delta ${doubt}; pruning nothing beyond deleted`,
    );

    return null;
  }

  return new Set([...(delta.present ?? []), ...(delta.tracked ?? [])]);
}

/** The last chunk of a delta that names the tree at all: a diffed delta names neither list. */
function isFullFinalChunk(delta: LedgerPruneDelta): boolean {
  return (
    isFinalChunk(delta) &&
    Boolean(delta.present?.length || delta.tracked !== undefined)
  );
}

function isFinalChunk({ seq, total }: LedgerPruneDelta): boolean {
  return seq === undefined || total === undefined || seq >= total;
}

/** `tracked` names only the tracked paths `present` leaves out, so an empty list is a runner that sent it, and an absent one is not. */
function doubtOf({ present, tracked }: LedgerPruneDelta): string | null {
  if (tracked === undefined) {
    return "carries no tracked list (a runner from before it was sent)";
  }

  return present?.length ? null : "carries an empty present selection";
}

/** A failed read prunes nothing: it is logged and counted as a failed mirror. */
async function ledgerRead(
  deps: LedgerReads,
  repo: string,
  kind: string,
): Promise<{ paths: string[]; pending: string[] } | null> {
  const held = HELD_KIND_OF[kind];

  try {
    return {
      paths: await deps.heldPaths(repo, held),
      pending: held === "test" ? await deps.pendingTestTombstones(repo) : [],
    };
  } catch (failure) {
    console.error(
      `[ingest-delta] ${kind} ${repo}: what Utopia holds was not read from the ledger; pruning nothing beyond deleted: ${errorMessage(failure)}`,
    );
    recordUtopiaMirrorFailure(repo);

    return null;
  }
}

function vanishedOf(
  repo: string,
  delta: LedgerPruneDelta,
  held: string[],
  tree: Set<string>,
): string[] | null {
  const selection = selectPruneCandidates(
    held,
    [...tree],
    () => true,
    modeOf(delta),
  );

  if (selection.outcome === "ok") {
    return selection.candidates;
  }
  console.warn(
    `[ingest-delta] ${delta.kind} ${repo}: refusing to prune ${selection.candidateCount} of the ${selection.inScopeDocCount} paths Utopia holds that the posted tree leaves out`,
  );

  return null;
}

/** `force` overrides the fuse for doc kinds only, as on a deployment with a graph store. */
function modeOf({ kind, force }: LedgerPruneDelta): "forced" | "guarded" {
  return force && kind !== "test-report" ? "forced" : "guarded";
}

/** Whether the delta describes the default branch's head: a re-run of an older job uploads an older tree, which lacks what later commits added. A head that cannot be read counts as not. */
async function atHead(
  deps: Pick<LedgerReads, "defaultBranchHead">,
  repo: string,
  delta: LedgerPruneDelta,
): Promise<boolean> {
  const head = await deps
    .defaultBranchHead(repo)
    .catch((failure: unknown) => doubtfulHead(repo, delta, failure));

  if (head === null || head.startsWith(delta.commit.toLowerCase())) {
    return head !== null;
  }
  console.warn(
    `[ingest-delta] ${delta.kind} ${repo}: ${delta.commit.slice(0, 9)} is not the default branch's head ${head.slice(0, 9)}; pruning nothing beyond deleted`,
  );

  return false;
}

function doubtfulHead(
  repo: string,
  delta: LedgerPruneDelta,
  failure: unknown,
): null {
  console.warn(
    `[ingest-delta] ${delta.kind} ${repo}: the default branch's head was not read; pruning nothing beyond deleted: ${errorMessage(failure)}`,
  );

  return null;
}
