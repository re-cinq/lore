// What a repository's switch-over runs on, wired as the mirror wires its writes: the stored states and the progress beside them, the documents' backfill, the push ledger, and the repository's knowledge base in Utopia under the deployment's write token.

import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  UtopiaError,
  utopiaClientFrom,
  type UtopiaEnv,
  type UtopiaSession,
} from "@re-cinq/lore-shared/utopia/utopia-client.js";
import {
  writeEdgeSets,
  type EdgeWriterDeps,
} from "@re-cinq/lore-shared/utopia/write-edge-sets.js";
import type { MirrorOutcome } from "@re-cinq/lore-shared/utopia/push-items.js";
import type { Pool } from "pg";
import { owesParts } from "../../../outbound/utopia/coverage-mirror-parts.js";
import {
  changeEdgeStates,
  storedEdgeStates,
} from "../../../outbound/utopia/edge-states.js";
import {
  markSwitchQuiet,
  openSetCount,
  saveSwitchProgress,
  setOwners,
  stampSwitchProgress,
  storedBaseOf,
  switchProgress,
} from "../../../outbound/utopia/edge-switch-ledger.js";
import {
  bareListedTestFiles,
  listHeldTestFiles,
  testFilesBehind,
  unlistTestFiles,
} from "../../../outbound/utopia/edge-switch-files.js";
import { backfillDocuments } from "../docs/backfill-docs.js";
import { coverageMirrorDeps } from "../kind-source.js";
import {
  coverageWriteLedger,
  withDocEdgeWriteLock,
} from "../test-coverage/coverage-write-ledger.js";
import { backfillDepsFor } from "../utopia-backfill.js";
import type { UnboundPhrase } from "../../../outbound/utopia/edge-switch-ledger.js";
import { forgetGoneFiles } from "./switch-gone-files.js";
import { BaseBusy } from "./switch-port.js";
import type {
  BaseMoves,
  Bound,
  Refused,
  StateChange,
  SwitchOverDeps,
} from "./switch-port.js";

interface SwitchWiring {
  env?: UtopiaEnv;
  /** Where the states and the progress are written: the route gives the connection that holds the switch-over's lock, so neither can be written once that lock is lost. */
  changeOn?: Pool;
}

/** Null when the repository's settings name no knowledge base, which is never set up here as an ingest sets one up, or the deployment holds no token to move its relations with. */
export async function switchOverDepsFor(
  pool: Pool,
  repo: string,
  { env = process.env, changeOn = pool }: SwitchWiring = {},
): Promise<SwitchOverDeps | null> {
  const kbId = env.UTOPIA_TOKEN ? await storedBaseOf(pool, repo) : null;

  return kbId === null
    ? null
    : {
        ...storedOf(pool, repo, changeOn),
        ...pushesOf(pool, repo),
        base: baseMovesOf(sessionOf(env), kbId),
      };
}

function sessionOf(env: UtopiaEnv): UtopiaSession {
  return utopiaClientFrom(env).withCredential(env.UTOPIA_TOKEN ?? "");
}

function storedOf(
  pool: Pool,
  repo: string,
  changeOn: Pool,
): Pick<SwitchOverDeps, "read" | "change" | "saveProgress" | "markQuiet"> {
  return {
    read: async () => ({
      states: await storedEdgeStates(pool, repo),
      progress: await switchProgress(pool, repo),
    }),
    change: (change) =>
      changeEdgeStates(changeOn, repo, change.states, writtenWith(change)),
    saveProgress: (progress) => saveSwitchProgress(changeOn, repo, progress),
    markQuiet: () => markSwitchQuiet(changeOn, repo),
  };
}

type Queryable = Pick<Pool, "query">;

/** What a change looks at again and writes under the edge-state lock, where no file write runs: a report that began, or a set a file write left open, since the checks refuses it. */
function writtenWith({ progress, setsLanded }: StateChange) {
  return async (db: Queryable, repo: string): Promise<Refused | void> => {
    if (await owesParts(db, repo)) {
      return "report";
    }

    if (setsLanded && (await openSetCount(db, repo)) > 0) {
      return "sets";
    }
    await stampSwitchProgress(db, repo, progress);
    await listHeldTestFiles(db, repo);
  };
}

function pushesOf(
  pool: Pool,
  repo: string,
): Omit<
  SwitchOverDeps,
  "read" | "change" | "saveProgress" | "markQuiet" | "base"
> {
  return {
    reportRunning: () => owesParts(pool, repo),
    pushDocs: () => pushDocs(pool, repo),
    forgetGoneTestFiles: () => forgetGoneTestFiles(pool, repo),
    testFilesBehind: (since) => testFilesBehind(pool, repo, since),
    openSets: () => openSetCount(pool, repo),
    cleanUpSets: () => cleanUpSets(pool, repo),
  };
}

/** The documents' backfill, which pushes each document that was not written under the states in force; the documents that failed. */
async function pushDocs(pool: Pool, repo: string): Promise<string[]> {
  const deps = await backfillDepsFor(pool, repo);

  enforceTrue(deps, Error, `${repo} has no Utopia knowledge base`);
  const branch = await deps!.files.defaultBranch();

  return (await backfillDocuments(deps!, branch)).failed;
}

/** The default branch's tree is asked through the wiring the documents' backfill reads the repository with. */
function forgetGoneTestFiles(pool: Pool, repo: string): Promise<void> {
  return forgetGoneFiles({
    bare: () => bareListedTestFiles(pool, repo),
    tree: () => defaultTree(pool, repo),
    unlist: (paths) => unlistTestFiles(pool, repo, paths),
  });
}

async function defaultTree(pool: Pool, repo: string): Promise<string[]> {
  const deps = await backfillDepsFor(pool, repo);

  enforceTrue(deps, Error, `${repo} has no Utopia knowledge base`);
  const { files } = deps!;

  return files.tree(await files.defaultBranch());
}

/** Every set the ledger holds deleted, each under its file's or document's write lock, as a deleted file's sets are; the sets that failed. */
async function cleanUpSets(
  pool: Pool,
  repo: string,
): Promise<{ owners: number; failed: string[] }> {
  const owners = await setOwners(pool, repo);
  const edges = owners.length > 0 ? await edgeWriterOf(pool, repo) : null;
  const failed: string[] = [];

  for (const key of owners) {
    const deleted = await deleteSetsOf({ pool, repo, edges: edges! }, key);

    failed.push(...deleted.failed);
  }

  return { owners: owners.length, failed };
}

async function edgeWriterOf(pool: Pool, repo: string): Promise<EdgeWriterDeps> {
  const edges = (await coverageMirrorDeps(pool, repo))?.edges;

  enforceTrue(
    edges,
    Error,
    `${repo} has no edge writer: its sets are deleted while a relation is still off statements`,
  );

  return edges!;
}

interface SetDeletes {
  pool: Pool;
  repo: string;
  edges: EdgeWriterDeps;
}

const NO_SETS = { sets: [] };

function deleteSetsOf(
  { pool, repo, edges }: SetDeletes,
  key: string,
): Promise<MirrorOutcome> {
  if (key.startsWith("doc:")) {
    return withDocEdgeWriteLock(pool, repo, key.slice(4), (before, ledger) =>
      writeEdgeSets(edges, ledger, { key, plan: NO_SETS }, before),
    );
  }
  const locked = coverageWriteLedger(repo, pool).withTestFileWrite;

  enforceTrue(locked, Error, "the coverage ledger holds no file lock");

  return locked!(key, (ledger, before) =>
    writeEdgeSets(edges, ledger, { key, plan: NO_SETS }, before),
  );
}

/** A relation's property in Utopia is keyed by the relation's name, as Lore's ontology declares it. */
function baseMovesOf(session: UtopiaSession, kbId: string): BaseMoves {
  return {
    pending: () => session.pendingJobs(kbId).catch(busy("its queue")),
    facts: (relation, origin) =>
      session
        .relationFactCount(kbId, relation, origin)
        .catch(busy(`the facts of ${relation}`)),
    bound: (relation) =>
      session
        .phrasesBoundTo(kbId, relation)
        .catch(busy(`the phrases of ${relation}`)),
    unbind: (phrase) => session.decidePhrase(kbId, phrase.id, {}),
    bind: (relation, phrase) => bindAgain(session, kbId, { relation, phrase }),
  };
}

/** A read Utopia answers 504 for, or that got no answer within the client's own wait, is not a failure of the switch-over: reads change nothing and are asked again. */
export function answeredLate(failure: unknown): boolean {
  return (
    (failure instanceof Error && failure.name === "TimeoutError") ||
    (failure instanceof UtopiaError && failure.status === 504)
  );
}

function busy(read: string): (failure: unknown) => never {
  return (failure) => {
    throw answeredLate(failure) ? new BaseBusy(read) : failure;
  };
}

interface Binding {
  relation: string;
  phrase: UnboundPhrase;
}

/** Binds the signature as it was bound, unless it stands bound to another relation now: someone decided it since, and that judgment stays. */
async function bindAgain(
  session: UtopiaSession,
  kbId: string,
  { relation, phrase }: Binding,
): Promise<Bound> {
  const named = await session
    .phrasesNamed(kbId, phrase.phrase)
    .catch(busy(`the phrase ${phrase.phrase}`));
  const now = named.find(({ id }) => id === phrase.id);

  if (now?.property && now.property !== relation) {
    return "taken";
  }

  return session
    .decidePhrase(kbId, phrase.id, {
      property: relation,
      direction: phrase.direction ?? "forward",
      ...(phrase.marks === null ? {} : { marks: phrase.marks }),
    })
    .then(() => "bound" as const, heldByEdgeSet);
}

/** Utopia's refusal of a token's binding to a relation an edge set still holds (RC-072) is no failure: the sets are written again without it, then it binds. */
function heldByEdgeSet(failure: unknown): Bound {
  const held =
    failure instanceof UtopiaError &&
    failure.status === 422 &&
    failure.body.includes("relation_written_as_edges");

  if (!held) {
    throw failure;
  }

  return "held";
}
