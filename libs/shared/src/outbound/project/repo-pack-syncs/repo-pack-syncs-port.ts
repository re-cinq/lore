import type { RepoPackSync } from "../../../domain/models/repo-pack-sync.js";

export interface RepoPackSyncsPort {
  /** The repository's last sync, or null before its first. */
  read(repo: string): Promise<RepoPackSync | null>;
  /** One row per repository: a second write replaces the first. */
  write(sync: RepoPackSync): Promise<void>;
}
