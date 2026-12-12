import { setTimeout as wait } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import type { PushedItemLedger } from "@re-cinq/lore-shared/utopia/mirror-document.js";
import {
  pushedItemsFor,
  recordOwedSweep,
  savePushedItems,
} from "../../../outbound/utopia/pushed-items.js";
import {
  clearIndexedCoverage,
  invalidateCoverage,
  recordIndexedCoverage,
} from "../../../outbound/utopia/coverage-by-file.js";
import type { Fence } from "./part-lease.js";

/** A test file's writes take the same lock in coverage workers and backfills. */
export function coverageWriteLedger(
  repo: string,
  pool: Pool,
  fence?: Fence,
): PushedItemLedger {
  const lockRepo = repo.toLowerCase();

  return {
    pushedFor: (key) => pushedItemsFor(pool, repo, key),
    record: (key, ids) => savePushedItems(pool, repo, key, ids),
    withTestFileWrite: (key, write) =>
      withCoverageLock(pool, [lockRepo, key], async (db, check) => {
        await fence?.();
        await invalidateCoverage(db, repo, key);
        const ledger = lockedLedger(db, repo, fence);

        return write(ledger, pushFence(fence, check));
      }),
  };
}

/** A document's edge set write under the lock a test file's write takes, keyed `doc:<path>`, so an ingest and a backfill of one document send one request at a time. Each request passes the lock's check first, and the set keys are read and recorded on the connection that holds the lock, so a writer that lost it records nothing over the one that took it. */
export function withDocEdgeWriteLock<Result>(
  pool: Pool,
  repo: string,
  path: string,
  write: (
    beforePush: () => Promise<void>,
    ledger: PushedItemLedger,
  ) => Promise<Result>,
): Promise<Result> {
  return withCoverageLock(
    pool,
    [repo.toLowerCase(), `doc:${path}`],
    (db, assertWritable) =>
      write(async () => assertWritable(), heldLedger(db, repo, assertWritable)),
  );
}

/** The push ledger on the connection that holds a lock, writing only while the lock holds. */
function heldLedger(
  db: Queryable,
  repo: string,
  assertWritable: () => void,
): PushedItemLedger {
  return {
    pushedFor: (key) => pushedItemsFor(db, repo, key),
    record: async (key, ids) => {
      assertWritable();
      await savePushedItems(db, repo, key, ids);
    },
  };
}

function pushFence(
  fence: Fence | undefined,
  assertWritable: () => void,
): Fence {
  return async () => {
    await fence?.();
    assertWritable();
  };
}

const coverageWrites = new WeakMap<Pool, Set<Promise<void>>>();
const LOCK_BUSY = Symbol("coverage file write in progress");
const LOCK_ARGS = "(hashtext($1), hashtext($2))";

type Queryable = Pick<Pool, "query">;

type LockedWrite<Result> = (
  client: PoolClient,
  assertWritable: () => void,
) => Promise<Result>;

// A session lock makes invalidation visible before any Utopia write.
async function withCoverageLock<Result>(
  pool: Pool,
  key: [string, string],
  write: LockedWrite<Result>,
): Promise<Result> {
  const inFlight = coverageWrites.get(pool) ?? new Set<Promise<void>>();
  const attempt = async () =>
    useLockedConnection(await pool.connect(), key, write);

  coverageWrites.set(pool, inFlight);

  for (;;) {
    const result = await withCoverageConnection(inFlight, attempt);

    if (result !== LOCK_BUSY) {
      return result;
    }
    await wait(100);
  }
}

// Keep connections available for lease renewals and trace reads.
async function withCoverageConnection<Result>(
  inFlight: Set<Promise<void>>,
  write: () => Promise<Result>,
): Promise<Result> {
  while (inFlight.size >= 2) {
    await Promise.race(inFlight);
  }
  const turn = write();
  const finished = () => undefined;
  const pending = turn.then(finished, finished);

  inFlight.add(pending);

  try {
    return await turn;
  } finally {
    inFlight.delete(pending);
  }
}

async function useLockedConnection<Result>(
  client: PoolClient,
  key: [string, string],
  write: LockedWrite<Result>,
): Promise<Result | typeof LOCK_BUSY> {
  const connection = watchConnection(client);
  let released = false;

  try {
    const result = await runLocked(client, key, connection, write).catch(
      connection.rethrow,
    );

    released = true;

    return result;
  } finally {
    client.release(!released);
    client.removeListener("error", connection.onError);
  }
}

function watchConnection(client: PoolClient) {
  let lost: Error | undefined;
  const onError = (error: Error) => {
    lost = coverageConnectionLost(error);
  };

  client.on("error", onError);

  return {
    onError,
    assertWritable: () => {
      if (lost) {
        throw lost;
      }
    },
    rethrow: (error: unknown): never => {
      throw lost ?? error;
    },
  };
}

function coverageConnectionLost(cause: Error): Error {
  return Object.assign(
    new Error("Coverage database connection lost", { cause }),
    { code: "08006" },
  );
}

async function runLocked<Result>(
  client: PoolClient,
  key: [string, string],
  { assertWritable }: ReturnType<typeof watchConnection>,
  write: LockedWrite<Result>,
): Promise<Result | typeof LOCK_BUSY> {
  const {
    rows: [lock],
  } = await client.query<{ locked: boolean }>(
    `SELECT pg_try_advisory_lock${LOCK_ARGS} AS locked`,
    key,
  );

  if (!lock.locked) {
    return LOCK_BUSY;
  }
  const result = await write(client, assertWritable);

  assertWritable();
  await client.query(`SELECT pg_advisory_unlock${LOCK_ARGS}`, key);

  return result;
}

function lockedLedger(
  db: Queryable,
  repo: string,
  fence?: Fence,
): PushedItemLedger {
  const before = new Map<string, string[]>();
  const oweRemoved = removedSweep(db, repo, before, fence);

  return {
    pushedFor: (key) => readRememberingIds(db, repo, key, before),
    record: async (key, ids) => {
      await oweRemoved(key, ids);
      await saveCoverageLedger(db, repo, key, ids);
    },
    recordItems: (key, statements) =>
      oweRemoved(
        key,
        statements.map(({ externalId }) => externalId),
      ).then(() => recordIndexedCoverage(db, repo, key, statements)),
  };
}

function saveCoverageLedger(
  db: Queryable,
  repo: string,
  key: string,
  ids: string[],
): Promise<void> {
  return key.startsWith("test:") && ids.length === 0
    ? clearIndexedCoverage(db, repo, key)
    : savePushedItems(db, repo, key, ids);
}

async function readRememberingIds(
  db: Queryable,
  repo: string,
  key: string,
  before: Map<string, string[]>,
): Promise<string[]> {
  const ids = await pushedItemsFor(db, repo, key);

  before.set(key, ids);

  return ids;
}

/** A test file's edge-set keys, landed (`/edge-sets:<key>`) or open (`/edge-sets-open:<key>`), name no statement item: a key leaving them owes no sweep. */
const EDGE_SETS_PREFIX = "/edge-sets";

/** The coverage worker owes the sweep before forgetting ids it removed. */
function removedSweep(
  db: Queryable,
  repo: string,
  before: Map<string, string[]>,
  fence?: Fence,
) {
  return async (key: string, ids: readonly string[]) => {
    await fence?.();

    if (
      fence &&
      !key.startsWith(EDGE_SETS_PREFIX) &&
      before.get(key)?.some((id) => !ids.includes(id))
    ) {
      await recordOwedSweep(db, repo);
    }
  };
}
