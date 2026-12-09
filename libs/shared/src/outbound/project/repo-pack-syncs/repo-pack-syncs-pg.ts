import {
  REPO_PACK_SYNC_COLUMNS,
  REPO_PACK_SYNC_TABLE,
  type RepoPackSync,
} from "../../../domain/models/repo-pack-sync.js";
import { fromRow, selectList } from "../../../lib/row.js";
import type { PgPool } from "../../memory-store.js";
import type { RepoPackSyncsPort } from "./repo-pack-syncs-port.js";

export class PgRepoPackSyncs implements RepoPackSyncsPort {
  constructor(private readonly pool: PgPool) {}

  async read(repo: string): Promise<RepoPackSync | null> {
    const { rows } = await this.pool.query(
      `SELECT ${selectList(REPO_PACK_SYNC_COLUMNS)} FROM ${REPO_PACK_SYNC_TABLE} WHERE repo = $1`,
      [repo],
    );

    return rows[0]
      ? fromRow<RepoPackSync>(REPO_PACK_SYNC_COLUMNS, rows[0])
      : null;
  }

  async write(sync: RepoPackSync): Promise<void> {
    await this.pool.query(UPSERT, upsertParams(sync));
  }
}

const UPSERT = `INSERT INTO ${REPO_PACK_SYNC_TABLE}
    (repo, commit_sha, below_version, applied_at, agents, skills, lines, refused_files, error, error_at)
  VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9, $10)
  ON CONFLICT (repo) DO UPDATE SET
    ${Object.values<string>(REPO_PACK_SYNC_COLUMNS)
      .filter((column) => column !== "repo")
      .map((column) => `${column} = EXCLUDED.${column}`)
      .join(", ")}`;

function upsertParams(sync: RepoPackSync): unknown[] {
  return [
    sync.repo,
    sync.commit,
    sync.belowVersion,
    sync.appliedAt,
    JSON.stringify(sync.agents),
    JSON.stringify(sync.skills),
    JSON.stringify(sync.lines),
    JSON.stringify(sync.refusedFiles),
    sync.error,
    sync.errorAt,
  ];
}
