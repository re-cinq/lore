import type { Pool } from "pg";
import {
  KnowledgeBackendSchema,
  KnowledgeLayerNameSchema,
  type KnowledgeBackend,
  type KnowledgeLayerName,
} from "@re-cinq/lore-shared/knowledge-backend.js";

interface RepoSettingsRow {
  settings?: {
    cross_repo?: boolean;
    cross_repo_repos?: unknown;
    context_backend?: unknown;
    knowledge_layer?: unknown;
  };
}

/** What a repo's own settings say about assembling its context: whether linked repos join in (`cross_repo`) and which store answers when the request names none (`knowledge_layer`, else the older `context_backend`; `projectBackend` picks). Where the knowledge layer keeps the repo is the layer's own business. */
export interface RepoContextSettings {
  crossRepo: boolean;
  /** The repos `settings.cross_repo_repos` links, read beside this one when cross-repo context is on. */
  linkedRepos?: string[];
  contextBackend?: KnowledgeBackend;
  /** The project's knowledge layer (#4100): its trace reads follow it too. */
  knowledgeLayer?: KnowledgeLayerName;
}

const NO_REPO_SETTINGS: RepoContextSettings = { crossRepo: false };

// One read of the repo's settings for every answer. Best-effort: a settings lookup failure degrades to the defaults rather than throwing — losing an enrichment must not cost the caller its own repo's context.
export async function repoContextSettings(
  pool: Pool | null,
  repo: string | undefined,
): Promise<RepoContextSettings> {
  if (!repo || !pool) {
    return NO_REPO_SETTINGS;
  }

  try {
    const { rows } = await pool.query<RepoSettingsRow>(
      `SELECT settings FROM lore.repos WHERE full_name = $1`,
      [repo],
    );

    return contextSettingsOf(rows[0]?.settings);
  } catch {
    return NO_REPO_SETTINGS;
  }
}

function contextSettingsOf(
  settings: RepoSettingsRow["settings"] = {},
): RepoContextSettings {
  const backend = KnowledgeBackendSchema.safeParse(settings.context_backend);
  const layer = KnowledgeLayerNameSchema.safeParse(settings.knowledge_layer);

  return {
    crossRepo: settings.cross_repo === true,
    ...linkedReposOf(settings.cross_repo_repos),
    ...(backend.success ? { contextBackend: backend.data } : {}),
    ...(layer.success ? { knowledgeLayer: layer.data } : {}),
  };
}

/** The repo names the setting lists; no field at all when it lists none. */
function linkedReposOf(
  value: unknown,
): Pick<RepoContextSettings, "linkedRepos"> {
  const linkedRepos = Array.isArray(value)
    ? value.filter(
        (repoName): repoName is string => typeof repoName === "string",
      )
    : [];

  return linkedRepos.length > 0 ? { linkedRepos } : {};
}
