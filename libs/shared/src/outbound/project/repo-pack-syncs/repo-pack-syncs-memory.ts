import type { RepoPackSync } from "../../../domain/models/repo-pack-sync.js";
import type { RepoPackSyncsPort } from "./repo-pack-syncs-port.js";

export class InMemoryRepoPackSyncs implements RepoPackSyncsPort {
  private readonly syncs = new Map<string, RepoPackSync>();

  async read(repo: string): Promise<RepoPackSync | null> {
    const stored = this.syncs.get(repo);

    return stored ? structuredClone(stored) : null;
  }

  async write(sync: RepoPackSync): Promise<void> {
    this.syncs.set(sync.repo, structuredClone(sync));
  }
}
