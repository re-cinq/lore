// The state an onboarding is decided on, read by the repository's identity instead of the spelling the caller typed (#4341): `lore.repos.full_name` is compared exactly by Postgres, GitHub answers every letter case of a name and the old name of a renamed repository, so a typed spelling that matched no row would read "never onboarded" for a repository that was.

import type { PoolClient } from "pg";
import {
  IN_FLIGHT_TASK_STATUSES,
  ONBOARD_IN_FLIGHT_TASK_SQL,
  onboardLockKey,
  toOnboardState,
  type OnboardRepoRow,
  type OnboardState,
  type OnboardTaskRow,
} from "@re-cinq/lore-shared";

/** The columns the decision reads of each row GitHub's answer could mean. */
type StoredRepoRow = OnboardRepoRow & { full_name: string };

/** `$1` = the name asked for, `$2` = the id GitHub gives for it, null when GitHub did not answer. */
const ROWS_OF_REPOSITORY_SQL = `SELECT full_name, onboarding_pr_merged, onboarding_pr_url
     FROM lore.repos WHERE lower(full_name) = lower($1) OR github_id = $2`;
const LOCKED_ROWS_SQL = `${ROWS_OF_REPOSITORY_SQL} FOR UPDATE`;

const LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext($1))";

/** The key two names of one GitHub repository share: a renamed repository, or one nobody has onboarded yet that is asked for under two names at once. */
export function onboardIdLockKey(githubId: string): string {
  return `lore.onboard-id:${githubId}`;
}

export interface LockedOnboardState {
  /** The name the repository's row holds, or the one asked for when it has none: every later read and write uses it. */
  fullName: string;
  state: OnboardState;
}

/** Takes the repository's advisory locks, then locks its rows and reads its state. The locks come in one order, all before any row lock: the GitHub id's (when GitHub gave one), the asked name's, and the stored name's when the row found by id holds another name. `merge-check` and the manual "onboarded" route set `onboarding_pr_merged` without the advisory lock, and the row lock makes them wait until this transaction ends. Must run inside a transaction. */
export async function lockedOnboardState(
  client: PoolClient,
  asked: string,
  githubId: string | undefined,
): Promise<LockedOnboardState> {
  const fullName = await lockedName(client, asked, githubId);
  const rows = await rowsOfRepository(client, LOCKED_ROWS_SQL, [
    asked,
    githubId,
  ]);

  return { fullName, state: await stateOf(client, fullName, rows) };
}

/** The stored name is read without a row lock, so that its advisory lock is still taken before any row is locked; under the id's lock no other onboarding can give the id another row meanwhile. */
async function lockedName(
  client: PoolClient,
  asked: string,
  githubId: string | undefined,
): Promise<string> {
  if (githubId !== undefined) {
    await client.query(LOCK_SQL, [onboardIdLockKey(githubId)]);
  }
  await client.query(LOCK_SQL, [onboardLockKey(asked)]);
  const fullName = storedName(
    await rowsOfRepository(client, ROWS_OF_REPOSITORY_SQL, [asked, githubId]),
    asked,
  );

  if (onboardLockKey(fullName) !== onboardLockKey(asked)) {
    await client.query(LOCK_SQL, [onboardLockKey(fullName)]);
  }

  return fullName;
}

async function rowsOfRepository(
  client: PoolClient,
  sql: string,
  [asked, githubId]: [string, string | undefined],
): Promise<StoredRepoRow[]> {
  const { rows } = await client.query<StoredRepoRow>(sql, [
    asked,
    githubId ?? null,
  ]);

  return rows;
}

/** A row under the asked name in any letter case, else the row that holds the repository's GitHub id (it was renamed since), else the name asked for. */
function storedName(rows: StoredRepoRow[], asked: string): string {
  const named = rows.filter(
    (row) => row.full_name.toLowerCase() === asked.toLowerCase(),
  );
  const candidates = named.length > 0 ? named : rows;
  const stored = candidates.find(hasMerged) ?? candidates.at(0);

  return stored?.full_name ?? asked;
}

function hasMerged(row: StoredRepoRow): boolean {
  return row.onboarding_pr_merged === true;
}

/** A merged row decides, under whatever name it is stored: the repository was onboarded before, also when it has been renamed since. */
async function stateOf(
  client: PoolClient,
  fullName: string,
  rows: StoredRepoRow[],
): Promise<OnboardState> {
  const { rows: taskRows } = await client.query<OnboardTaskRow>(
    ONBOARD_IN_FLIGHT_TASK_SQL,
    [fullName, [...IN_FLIGHT_TASK_STATUSES]],
  );
  const deciding =
    rows.find(hasMerged) ??
    rows.find((row) => row.full_name === fullName) ??
    rows.at(0);

  return toOnboardState(deciding, taskRows[0]);
}
