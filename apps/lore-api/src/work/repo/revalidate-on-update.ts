import { errorMessage } from "@re-cinq/lore-shared";
import type { IngestStart, StoredValidation } from "@re-cinq/lore-shared";

export interface RevalidateDeps {
  onboarded(repo: string): Promise<boolean>;
  startIngest(repo: string): Promise<IngestStart>;
  validate(repo: string, ingest: IngestStart): Promise<StoredValidation>;
  save(repo: string, stored: StoredValidation): Promise<void>;
  log(line: string): void;
}

/** Re-runs the onboarding checks after an "Update setup" for a repository whose onboarding pull request already merged; never throws. */
export async function revalidateOnUpdate(
  deps: RevalidateDeps,
  repo: string,
): Promise<StoredValidation | null> {
  try {
    if (!(await deps.onboarded(repo))) {
      return null;
    }
    const ingest = await deps.startIngest(repo);
    const stored = await deps.validate(repo, ingest);

    await deps.save(repo, stored);

    return stored;
  } catch (err) {
    deps.log(`[onboarding-check] ${repo}: ${errorMessage(err)}`);

    return null;
  }
}
