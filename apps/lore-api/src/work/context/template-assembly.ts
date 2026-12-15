// The template assembly: one query answered from every source of the repository's backend in a template's order. The context builder answers each of its questions with it, and /api/context serves it whenever the builder cannot run.

import type { Pool } from "pg";
import { contextTrace } from "@re-cinq/lore-shared/project/graphless-project.js";
import { assembleContext } from "@re-cinq/lore-server-core/features/context/context-assembly.js";
import {
  repoContextSettings,
  type RepoContextSettings,
} from "@re-cinq/lore-server-core/features/context/cross-repo.js";
import {
  projectBackend,
  resolveBackend,
  type KnowledgeBackend,
} from "@re-cinq/lore-shared/knowledge-backend.js";
import { knowledgeLayerFor } from "../knowledge/knowledge-layer.js";

export interface AssembleOptions {
  repo?: string;
  template?: string;
  maxTokens?: number;
  agentId?: string;
  crossRepoRequested: boolean;
  backend?: KnowledgeBackend;
  readableRepos?: string[] | null;
  /** A visit token's call: settings never open it to other repositories. */
  confined?: boolean;
}

export interface AssemblyScope {
  settings: RepoContextSettings;
  backend: KnowledgeBackend;
}

/** The repository's settings and the store its context is read from: the one asked for, else the repository's own, else the install's default: Utopia where it has a reader, Lore's own store where it has none. */
export async function assemblyScope(
  pool: Pool,
  repo: string | undefined,
  requested: KnowledgeBackend | undefined,
): Promise<AssemblyScope> {
  const settings = await repoContextSettings(pool, repo);

  return {
    settings,
    backend: resolveBackend(requested, projectBackend(settings)),
  };
}

export async function templateAssembly(
  pool: Pool,
  query: string,
  opts: AssembleOptions & AssemblyScope,
): Promise<Awaited<ReturnType<typeof assembleContext>>> {
  return assembleContext(pool, query, await engineOptions(pool, opts));
}

/** The trace is always kept (in memory only) because the assembly report reads it; the response still carries it only on `debug`. */
async function engineOptions(
  pool: Pool,
  opts: AssembleOptions & AssemblyScope,
) {
  return {
    templateName: opts.template,
    maxTokens: opts.maxTokens,
    repo: opts.repo || undefined,
    agentId: opts.agentId,
    crossRepo:
      !opts.confined && (opts.crossRepoRequested || opts.settings.crossRepo),
    linkedRepos: opts.settings.linkedRepos,
    linkedBases: opts.settings.linkedBases,
    debug: true,
    graph: contextTrace("lore-api", () => pool, opts.settings.knowledgeLayer),
    backend: opts.backend,
    readableRepos: opts.readableRepos,
    knowledge: knowledgeLayerFor(pool),
  };
}
