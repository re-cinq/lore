import {
  searchMemories,
  type MemorySearchOptions,
  type MemorySearchResult,
} from "./memory-search.js";
import { resolveChunkSchemaForRepo } from "../chunks/chunk-schema.js";
import type { PgPool } from "../../memory-store.js";
import type { FetchResult } from "./context-assembly-types.js";
import { mkItem } from "./context-assembly-items.js";
import {
  hybridChunkSearch,
  type ChunkSearchResult,
  type ChunkSearchHit,
} from "./context-assembly-chunk-search.js";
import type {
  SourceFetcher,
  SourceReader,
} from "./context-assembly-fetchers-types.js";
import type { SourceItem } from "./context-assembly-format.js";

/** Content/knowledge context sources: repo docs+specs, source code, ADRs, agent memory, episodes, and rule files. */

const RECENT_CONFLICTS_SQL = `SELECT new_fact_id FROM memory.fact_conflicts
       WHERE new_fact_id = ANY($1) AND created_at > now() - interval '7 days'`;

async function fetchMemories(
  pool: PgPool,
  query: string,
  options: MemorySearchOptions = {},
): Promise<FetchResult> {
  try {
    const results = await searchMemories(pool, query, {
      limit: 10,
      ...options,
    });

    if (results.length === 0) {
      return { sources: [], status: "empty" };
    }
    const conflictSet = await memoriesConflictSet(pool, factIdsOf(results));
    const sources = results.map((r) => toMemoryItem(r, conflictSet));

    return { sources, status: "ok" };
  } catch {
    return { sources: [], status: "error" };
  }
}

function factIdsOf(results: MemorySearchResult[]): string[] {
  return results
    .filter((r) => r.id && (r.source === "fact" || r.source === "episode"))
    .map((r) => r.id!);
}

async function memoriesConflictSet(
  pool: PgPool,
  factIds: string[],
): Promise<Set<string>> {
  const conflictSet = new Set<string>();

  if (factIds.length === 0) {
    return conflictSet;
  }

  try {
    for (const conflict of await conflictIdRows(pool, factIds)) {
      conflictSet.add(conflict.new_fact_id);
    }
  } catch {
    /* non-fatal */
  }

  return conflictSet;
}

async function conflictIdRows(pool: PgPool, factIds: string[]) {
  const { rows } = await pool.query<{ new_fact_id: string }>(
    RECENT_CONFLICTS_SQL,
    [factIds],
  );

  return rows;
}

export function toMemoryItem(
  result: MemorySearchResult,
  conflictSet: Set<string>,
): SourceItem {
  const tag = result.confidence ? ` [${result.confidence}]` : "";
  const conflict = result.id && conflictSet.has(result.id) ? " [CONFLICT]" : "";

  return mkItem(
    `**${result.key}** (${result.source})${tag}${conflict}: ${result.value}`,
    {
      source_path: result.key,
      content_type: result.source,
      ...measured(result),
    },
  );
}

async function fetchEpisodes(
  pool: PgPool,
  query: string,
  reader: SourceReader = {},
): Promise<FetchResult> {
  try {
    // Asked for as episodes, not filtered out of a mixed top-5 — memories and facts outrank episodes often enough that the post-filter left this section empty on every call.
    const episodes = await searchMemories(pool, query, {
      ...reader,
      limit: 5,
      sources: ["episode"],
    });

    if (episodes.length === 0) {
      return { sources: [], status: "empty" };
    }

    return { sources: episodes.map(toEpisodeItem), status: "ok" };
  } catch {
    return { sources: [], status: "error" };
  }
}

function measured(result: MemorySearchResult): { similarity?: number } {
  return result.similarity === undefined
    ? {}
    : { similarity: result.similarity };
}

export function toEpisodeItem(result: MemorySearchResult): SourceItem {
  return mkItem(`**${result.key}**: ${result.value}`, {
    source_path: result.key,
    content_type: "episode",
    ...measured(result),
  });
}

async function fetchRules(
  pool: PgPool,
  query: string,
  repo: string,
): Promise<FetchResult> {
  try {
    const rows = await ruleChunks(pool, repo);

    if (rows.length === 0) {
      return { sources: [], status: "empty" };
    }
    const matched = matchRules(rows, query);

    // No keyword match is distinct from "no rules exist" — surface it in the trace.
    if (matched.length === 0) {
      return { sources: [], status: "no-match" };
    }

    return { sources: matched.map(toRuleItem), status: "ok" };
  } catch {
    return { sources: [], status: "error" };
  }
}

async function ruleChunks(
  pool: PgPool,
  repo: string,
): Promise<ChunkSearchHit[]> {
  const schema = await resolveChunkSchemaForRepo(pool, repo);
  const { rows } = await pool.query<ChunkSearchHit>(
    `SELECT content, file_path FROM ${schema}.chunks
       WHERE repo = $1 AND content_type = 'rule'
       ORDER BY file_path`,
    [repo],
  );

  return rows;
}

function matchRules(rows: ChunkSearchHit[], query: string): ChunkSearchHit[] {
  const queryWords = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w: string) => w.length > 2);

  return rows.filter((r) => {
    const fileName = r.file_path.replace(/.*\//, "");
    const ruleName = fileName.replace(/\.md$/, "").toLowerCase();

    return queryWords.some(
      (w: string) => ruleName.includes(w) || w.includes(ruleName),
    );
  });
}

function toRuleItem(row: ChunkSearchHit): SourceItem {
  return mkItem(row.content, {
    source_path: row.file_path,
    content_type: "rule",
  });
}

async function hybridSource(
  pool: PgPool,
  query: string,
  repo: string | undefined,
  { contentTypes, limit }: { contentTypes: string[]; limit: number },
): Promise<FetchResult> {
  if (!repo) {
    return { sources: [], status: "empty" };
  }

  try {
    return fetchResultOf(
      await hybridChunkSearch(pool, query, repo, { contentTypes, limit }),
    );
  } catch {
    return { sources: [], status: "error" };
  }
}

function fetchResultOf({
  items: sources,
  vectorLegRows,
}: ChunkSearchResult): FetchResult {
  return {
    sources,
    status: sources.length > 0 ? "ok" : "empty",
    ...(vectorLegRows === undefined ? {} : { vectorLegRows }),
  };
}

const MENTIONS_TESTS_RE =
  /\b(tests?|testing|spec files?|vitest|jest|coverage|flaky)\b/i;

function codeTypesFor(query: string): string[] {
  return MENTIONS_TESTS_RE.test(query) ? ["code", "test"] : ["code"];
}

/** How many documents a section keeps, whichever store answers it. */
export const ITEM_LIMITS = { repo: 5, code: 6, adrs: 10 } as const;

export const contentFetchers: Record<string, SourceFetcher> = {
  // Repo conventions: docs + specs (ADRs are their own section); hybrid ranking avoids floating unrelated web-ui specs on term overlap alone.
  repo: (pool, query, repo) =>
    hybridSource(pool, query, repo, {
      contentTypes: ["doc", "spec"],
      limit: ITEM_LIMITS.repo,
    }),

  // Source code the task touches — previously NEVER retrieved, so implementation tasks got zero of the files they edit. Tests join only when the question is about tests: a test file keyword-matches every symbol it exercises and outranked the source otherwise.
  code: (pool, query, repo) =>
    hybridSource(pool, query, repo, {
      contentTypes: codeTypesFor(query),
      limit: ITEM_LIMITS.code,
    }),

  // Commit history is Utopia's alone (specs/utopia-graph-mirror FR13.11): the Lore database keeps no commits.
  history: async () => ({ sources: [], status: "disabled" }),

  // ADRs ranked by relevance (hybrid vector+keyword) to the query.
  adrs: (pool, query, repo) =>
    hybridSource(pool, query, repo, {
      contentTypes: ["adr"],
      limit: ITEM_LIMITS.adrs,
    }),

  memories: (pool, query, _repo, reader) => fetchMemories(pool, query, reader),

  facts: (pool, query, _repo, reader) =>
    fetchMemories(pool, query, { ...reader, sources: ["fact"] }),

  episodes: (pool, query, _repo, reader) => fetchEpisodes(pool, query, reader),

  async rules(pool, query, repo): Promise<FetchResult> {
    // Load .claude/rules/*.md files whose filename keyword-matches the query.
    if (!repo) {
      return { sources: [], status: "empty" };
    }

    return fetchRules(pool, query, repo);
  },
};
