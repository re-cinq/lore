// The repo base image (specs/lore-agents FR-BASE-SETTING): not two-key governed, so admin scope, the approved list and an audit row are its whole gate.

import { runInTransaction, type PgPool } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { BaseImageSchema } from "@re-cinq/lore-shared/models/approved-images.js";
import { PgAudit } from "@re-cinq/lore-shared/project/audit/audit-pg.js";

export interface BaseImageChange {
  from: string | null;
  to: string | null;
}

export interface BaseImageAudit {
  repo: string;
  change: BaseImageChange | null;
  /** The person's login, or `service` for a token that names no one. */
  actor: string;
}

/** The change a patch makes to the base image, refused unless it names an approved image or null. Resending the stored value is no change, so a value set before the approved list existed does not block the page's other settings. */
export function enforcedBaseImageChange(
  sent: unknown,
  stored: string | null,
): BaseImageChange | null {
  if (sent === undefined || sent === stored) {
    return null;
  }
  enforceTrue(
    sent === null || BaseImageSchema.safeParse(sent).success,
    apiError(400),
    "base_image must be one of the approved images",
  );

  return { from: stored, to: sent as string | null };
}

/** A base image change and its audit row land together, the row after the update, so no change goes unaudited and no row records a change that never happened. */
export async function saveAudited(
  pool: PgPool,
  { repo, change, actor }: BaseImageAudit,
  save: (db: PgPool) => Promise<void>,
): Promise<void> {
  if (change === null) {
    await save(pool);

    return;
  }

  await runInTransaction(pool, async (tx) => {
    await save(tx);
    await new PgAudit(tx).write({
      event_type: "repo_base_image_changed",
      repo,
      actor,
      payload: { ...change },
    });
  });
}
