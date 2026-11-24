import type { Pool } from "pg";
import { backfillRepoIdentities } from "../work/repo/repo-identity-backfill.js";
import { refreshDefaultBranches } from "../work/repo/default-branch-refresh.js";
import type { RepoIdentityOf } from "../work/tokens/repo-ci-token.js";

/** Before the server listens, every repository row without GitHub's ids asks for them, so the repo guard refuses only a row GitHub does not answer for (FR-051, FR-052). A failed backfill is logged and the server starts; it runs again next boot. */
export async function backfillRepoIdentitiesAtBoot(pool: Pool): Promise<void> {
  try {
    const unresolved = await backfillRepoIdentities(pool);

    if (unresolved.length > 0) {
      console.error(
        `[lore-api] repository rows without a GitHub id, refused until an operator resolves them: ${unresolved.join(", ")}`,
      );
    }
  } catch (err) {
    console.error(
      `[lore-api] repository identity backfill failed, it runs again next boot:`,
      err,
    );
  }
}

/** Never rejects, so lore-api starts it after the server listens without awaiting it: a slow or absent GitHub never holds the start, and readers take a row without a branch to use "main" meanwhile (FR-051, FR-157). */
export async function refreshDefaultBranchesAtBoot(
  pool: Pool,
  identityOf?: RepoIdentityOf,
): Promise<void> {
  try {
    await refreshDefaultBranches(pool, identityOf);
  } catch (err) {
    console.error(
      `[lore-api] default branch refresh failed, it runs again next boot:`,
      err,
    );
  }
}
