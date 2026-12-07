// The knowledge layer a project names in `lore.repos.settings.knowledge_layer` (#4100), read where a project's trace port is composed.

import {
  KnowledgeLayerNameSchema,
  type KnowledgeLayerName,
} from "../../../domain/knowledge-backend.js";
import type { PgPool } from "../../memory-store.js";

/** The layer the repository's settings name, or none when they name none or name something else. Throws when the settings cannot be read, for a caller that must not answer from another store. */
export async function readProjectLayer(
  pool: PgPool,
  repo: string,
): Promise<KnowledgeLayerName | undefined> {
  const { rows } = await pool.query<{ layer: unknown }>(
    `SELECT settings->>'knowledge_layer' AS layer FROM lore.repos WHERE full_name = $1`,
    [repo],
  );
  const layer = KnowledgeLayerNameSchema.safeParse(rows[0]?.layer);

  return layer.success ? layer.data : undefined;
}

/** As `readProjectLayer`, but a failed read leaves the install's choice standing, as before the setting, and says so in one warning naming the repository. */
export async function projectLayerOf(
  pool: PgPool,
  repo: string,
): Promise<KnowledgeLayerName | undefined> {
  try {
    return await readProjectLayer(pool, repo);
  } catch (err) {
    console.warn(
      `[knowledge] ${repo}: settings unreadable, the install's layer answers: ${err instanceof Error ? err.message : String(err)}`,
    );

    return undefined;
  }
}
