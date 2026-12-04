// Where each kind of a knowledge scope lives in Utopia, for the Utopia adapter of the knowledge layer: a repository's documents in the `docs` source `settings.utopia` names, its coverage, history and issues in the kind sources of lore.utopia_kind_sources, all read in the knowledge base `settings.utopia` names; the memories and episodes of a repository or of the org's `<org>/memory` base in lore.utopia_memory_sources.

import type { Pool } from "pg";
import { UtopiaMirrorSettingsSchema } from "@re-cinq/lore-shared/models/repo-settings.js";
import type { UtopiaEnv } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import type {
  KnowledgeKind,
  KnowledgeScope,
} from "@re-cinq/lore-shared/project/knowledge/knowledge-port.js";
import type {
  UtopiaSourceLocator,
  UtopiaSourceRef,
} from "@re-cinq/lore-shared/project/knowledge/knowledge-utopia.js";
import {
  kindSourceIdsFor,
  type MirrorKind,
} from "../../outbound/utopia/kind-sources.js";
import { memorySourceIdsFor } from "../../outbound/utopia/memory-sources.js";
import { orgMemoryBase } from "./memory/utopia-memory-base.js";

const MIRROR_KINDS: Partial<Record<KnowledgeKind, MirrorKind>> = {
  coverage: "test-coverage",
  history: "git-history",
  issues: "issues",
};

interface RepoMirror {
  kbId: string;
  docsSourceId: string | null;
}

/** The locator of one request: each repository's settings, and each source of a scope, are read once however often they are asked for. */
export function utopiaSourceLocator(
  pool: Pool,
  env: UtopiaEnv = process.env,
): UtopiaSourceLocator {
  const mirrorOf = once((repo: string) => repoMirror(pool, repo));
  const locate: UtopiaSourceLocator = async (scope, kind) => {
    if (kind === "memories" || kind === "episodes") {
      return memorySource(pool, baseOf(scope, env), kind);
    }

    return "repo" in scope
      ? repoSource(pool, scope.repo, kind, await mirrorOf(scope.repo))
      : null;
  };
  const located = once((key: string) => {
    const [scope, kind] = JSON.parse(key) as [KnowledgeScope, KnowledgeKind];

    return locate(scope, kind);
  });

  return (scope, kind) => located(JSON.stringify([scope, kind]));
}

/** A read kept per key for the life of the locator; a read that failed is kept too, so one request sees one answer. */
function once<T>(
  read: (key: string) => Promise<T>,
): (key: string) => Promise<T> {
  const reads = new Map<string, Promise<T>>();

  return (key) => {
    const kept = reads.get(key) ?? read(key);

    reads.set(key, kept);

    return kept;
  };
}

/** The repository's own base, or the org's: null on a deployment that names no org. */
function baseOf(scope: KnowledgeScope, env: UtopiaEnv): string | null {
  return "repo" in scope ? scope.repo : (orgMemoryBase(env)?.name ?? null);
}

async function memorySource(
  pool: Pool,
  base: string | null,
  kind: "memories" | "episodes",
): Promise<UtopiaSourceRef | null> {
  const stored = base ? await memorySourceIdsFor(pool, base, kind) : null;

  return stored ? { kbId: stored.kbId, sourceId: stored.id } : null;
}

async function repoSource(
  pool: Pool,
  repo: string,
  kind: KnowledgeKind,
  mirror: RepoMirror | null,
): Promise<UtopiaSourceRef | null> {
  if (!mirror) {
    return null;
  }

  if (kind === "docs") {
    return mirror.docsSourceId
      ? { kbId: mirror.kbId, sourceId: mirror.docsSourceId }
      : null;
  }
  const mirrorKind = MIRROR_KINDS[kind];
  const stored = mirrorKind
    ? await kindSourceIdsFor(pool, repo, mirrorKind)
    : null;

  return stored ? { kbId: mirror.kbId, sourceId: stored.id } : null;
}

/** The knowledge base `settings.utopia` names, with its `docs` source once the first document was pushed; null before the repository has one. */
async function repoMirror(
  pool: Pool,
  repo: string,
): Promise<RepoMirror | null> {
  const settings = await repoSettings(pool, repo);
  const mirror = UtopiaMirrorSettingsSchema.safeParse(settings?.utopia);

  return mirror.success
    ? {
        kbId: mirror.data.kb_id,
        docsSourceId: mirror.data.docs_source_id ?? null,
      }
    : null;
}

/** The repository's settings; a read that fails rejects, so a search says it failed rather than that nothing is set up. */
async function repoSettings(
  pool: Pool,
  repo: string,
): Promise<{ utopia?: unknown } | null> {
  const { rows } = await pool.query<{ settings?: { utopia?: unknown } }>(
    `SELECT settings FROM lore.repos WHERE full_name = $1`,
    [repo],
  );

  return rows.at(0)?.settings ?? null;
}
