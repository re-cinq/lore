import { errorMessage } from "@re-cinq/lore-shared";
import type { IngestStart, StoredValidation } from "@re-cinq/lore-shared";

export interface RevalidateDeps {
  onboarded(repo: string): Promise<boolean>;
  startIngest(repo: string): Promise<IngestStart>;
  /** `repo` is the name GitHub is called on; `storedAs` the name the repository's row holds, whose own webhook secret is used. */
  validate(
    repo: string,
    ingest: IngestStart,
    storedAs: string,
  ): Promise<StoredValidation>;
  save(repo: string, stored: StoredValidation): Promise<void>;
  log(line: string): void;
}

/** Re-runs the onboarding checks after an "Update setup" for a repository whose onboarding pull request already merged; never throws. `repo` is the name its row holds, read and saved under; `githubRepo` the name GitHub answers for it, on which every GitHub call is made. They differ for a renamed repository whose row still holds its old name (#4341). */
export async function revalidateOnUpdate(
  deps: RevalidateDeps,
  repo: string,
  githubRepo: string = repo,
): Promise<StoredValidation | null> {
  try {
    if (!(await deps.onboarded(repo))) {
      return null;
    }
    const ingest = await deps.startIngest(githubRepo);
    const stored = await deps.validate(githubRepo, ingest, repo);

    await deps.save(repo, stored);

    return stored;
  } catch (err) {
    deps.log(`[onboarding-check] ${repo}: ${errorMessage(err)}`);

    return null;
  }
}
