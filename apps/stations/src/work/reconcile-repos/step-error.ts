// FR-368: a step of the reconciliation job records its failure in lore.repos.last_error under its own prefix, and its success clears only an error carrying that prefix, so lore-api's errors and the other steps' survive.
import { getPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

export type MoveStep = "workflow" | "token" | "secret";

export async function recordingLastError(
  repo: string,
  step: MoveStep,
  run: () => Promise<boolean>,
): Promise<boolean> {
  let moved: boolean;

  try {
    moved = await run();
  } catch (error) {
    await setStepError(repo, step, error);
    throw error;
  }
  await clearStepError(repo, step);

  return moved;
}

/** The error's own text is kept whole after the prefix, so a commit GitHub refused for the missing Workflows permission still reads as one (`github-workflows-permission`). An update that changed no row recorded nothing (the repository's row is gone, or was renamed), and throws: a caller must not take the failure for recorded. */
export async function setStepError(
  repo: string,
  step: MoveStep,
  error: unknown,
): Promise<void> {
  const { rowCount } = await getPool().query(
    "UPDATE lore.repos SET last_error = $2 WHERE full_name = $1",
    [repo, `${step}: ${String(error)}`],
  );

  enforceTrue(
    rowCount !== 0,
    Error,
    `${repo} has no row in lore.repos, so its ${step} error is recorded nowhere: ${String(error)}`,
  );
}

export async function clearStepError(
  repo: string,
  step: MoveStep,
): Promise<void> {
  await getPool().query(
    "UPDATE lore.repos SET last_error = NULL WHERE full_name = $1 AND last_error LIKE $2",
    [repo, `${step}: %`],
  );
}
