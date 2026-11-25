import { enforceTrue } from "../../lib/enforce.js";
// The Postgres side of RunStartStore: run starts in `lore.run_starts`, the repository's GitHub numeric id from `lore.repos`.
import type { Pool } from "pg";
import { RUN_START_TABLE } from "../../domain/models/run-start.js";
import type { RunStartRow, RunStartStore } from "./run-starts.js";

export class PgRunStartStore implements RunStartStore {
  constructor(private readonly pool: Pick<Pool, "query">) {}

  async githubRepoIdOf(repo: string): Promise<number> {
    const { rows } = await this.pool.query<{ github_id: string | null }>(
      "SELECT github_id FROM lore.repos WHERE LOWER(full_name) = LOWER($1) LIMIT 1",
      [repo],
    );
    const id = rows.at(0)?.github_id;

    enforceTrue(id, Error, `no GitHub id recorded for repository ${repo}`);

    return Number(id);
  }

  async record(row: RunStartRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO ${RUN_START_TABLE} (run_id, start_kind, actor_github_id, github_repo_id)
       VALUES ($1, $2, $3, $4) ON CONFLICT (run_id) DO NOTHING`,
      [row.runId, row.startKind, row.actorGithubId, row.githubRepoId],
    );
  }
}
