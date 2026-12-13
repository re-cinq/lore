// The ingest-side door for source files: a code delta is pushed to, or tombstoned from, the repo's `test-coverage` Utopia source when its knowledge base can be had, through the same deps and ledger as a test report.

import type { Pool } from "pg";
import { getPool } from "@re-cinq/lore-server-core/platform/db.js";
import {
  mirrorCodeFiles,
  tombstoneCodeFiles,
  type CodeDeltaInput,
} from "@re-cinq/lore-shared/utopia/mirror-code.js";
import { settled } from "../repo-mirror.js";
import { coverageDepsFor, ledgerUpkeep } from "./mirror-coverage.js";
import { utopiaRepoName } from "../../../outbound/utopia/utopia-repo-name.js";

/** A code delta's files as the delta route received them. */
export type MirroredCode = Omit<CodeDeltaInput, "repo">;

export async function mirrorCodeFor(
  repo: string,
  code: MirroredCode,
  pool: Pool = getPool(),
): Promise<void> {
  const deps = await coverageDepsFor(repo, pool);

  if (deps) {
    const named = await utopiaRepoName(pool, repo);

    settled(
      await mirrorCodeFiles(
        { ...deps, ...ledgerUpkeep(repo, pool) },
        { repo: named, ...code },
      ),
    );
  }
}

export async function unmirrorCodeFor(
  repo: string,
  paths: string[],
  pool: Pool = getPool(),
): Promise<void> {
  const deps = await coverageDepsFor(repo, pool);

  if (deps) {
    settled(
      await tombstoneCodeFiles({ ...deps, ...ledgerUpkeep(repo, pool) }, paths),
    );
  }
}
