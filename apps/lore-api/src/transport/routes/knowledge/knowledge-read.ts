// A repository's knowledge layer, read in Lore's own shapes (specs/lore-sdk FR-012): a search over what Lore keeps there and one item by its key. Both read through the knowledge port; neither names the store behind it.

import { z } from "zod";
import type { Pool } from "pg";
import type { Request, ResponseToolkit, ServerRoute } from "@hapi/hapi";
import type {
  KnowledgeHit,
  KnowledgeKind,
  KnowledgeLayer,
} from "@re-cinq/lore-shared/project/knowledge/knowledge-port.js";
import { NO_KNOWLEDGE_LAYER } from "@re-cinq/lore-shared/project/knowledge/knowledge-port.js";
import { errorMessage } from "@re-cinq/lore-shared/error-classify.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { knowledgeLayerFor } from "../../../work/knowledge/knowledge-layer.js";

const HELD_KINDS: Record<KnowledgeKind, true> = {
  docs: true,
  coverage: true,
  history: true,
  issues: true,
  memories: true,
  episodes: true,
};
const KINDS = Object.keys(HELD_KINDS) as [KnowledgeKind, ...KnowledgeKind[]];
const MAX_LIMIT = 50;
const LAST_HIT = 100;

const KindSchema = z.enum(KINDS);

interface Bounds {
  min: number;
  max: number;
  fallback: number;
}

function wholeNumber({ min, max, fallback }: Bounds) {
  return z.coerce // eslint-disable-line re-lint/max-member-chain -- pipeline over a value already in hand
    .number()
    .int()
    .min(min)
    .max(max)
    .default(fallback);
}

const SearchQuery = z
  .object({
    query: z.string().min(1),
    kind: KindSchema.optional(),
    limit: wholeNumber({ min: 1, max: MAX_LIMIT, fallback: 10 }),
    offset: wholeNumber({ min: 0, max: LAST_HIT, fallback: 0 }),
  })
  .refine(({ limit, offset }) => offset + limit <= LAST_HIT, {
    message: `offset + limit reaches past hit ${LAST_HIT}`,
  });

type SearchQuery = z.infer<typeof SearchQuery>;

const HitSchema = z.object({
  kind: KindSchema.nullable(),
  key: z.string().nullable(),
  text: z.string(),
  score: z.number(),
  seq: z.number(),
});

const SearchAnswerSchema = z.object({
  status: z.enum(["ok", "not_set_up"]),
  hits: z.array(HitSchema),
  has_more: z.boolean(),
});

const ItemQuery = z.object({
  kind: KindSchema,
  key: z.string().min(1),
});

type ItemQuery = z.infer<typeof ItemQuery>;

const ItemAnswerSchema = z.object({
  status: z.enum(["found", "not_found", "not_set_up"]),
  content: z.string().nullable(),
});

const RepoParams = z.object({
  owner: z.string().min(1),
  repo: z.string().min(1),
});

const SEARCH_ROUTE = {
  method: "GET",
  path: "/api/repos/{owner}/{repo}/knowledge/search",
  options: zodResponse(
    {
      ...bearerScope("read"),
      ...repoLevel("read"),
      validate: {
        params: zodValidate(RepoParams),
        query: zodValidate(SearchQuery),
      },
    },
    SearchAnswerSchema,
    {
      name: "KnowledgeSearchResults",
      description:
        "The passages of the repository's knowledge layer that best match a query, of one kind or of every kind; not_set_up when the layer holds nothing of the repository",
      errors: [400],
    },
  ),
} satisfies Omit<ServerRoute, "handler">;

const ITEM_ROUTE = {
  method: "GET",
  path: "/api/repos/{owner}/{repo}/knowledge/items",
  options: zodResponse(
    {
      ...bearerScope("read"),
      ...repoLevel("read"),
      validate: {
        params: zodValidate(RepoParams),
        query: zodValidate(ItemQuery),
      },
    },
    ItemAnswerSchema,
    {
      name: "KnowledgeItem",
      description:
        "One item of the repository's knowledge layer by its kind and the key Lore stored it under: its content, or that it is not there, or that the layer holds nothing of that kind",
      errors: [400],
    },
  ),
} satisfies Omit<ServerRoute, "handler">;

export function knowledgeReadRoutes(getPool: () => Pool | null): ServerRoute[] {
  const layer = () => knowledgeLayerFor(getPool()) ?? NO_KNOWLEDGE_LAYER;

  return [
    {
      ...SEARCH_ROUTE,
      handler: ({ params, query }, h) =>
        unreadableAs502(h, () =>
          searched(layer(), repoOf(params), query as SearchQuery),
        ),
    },
    {
      ...ITEM_ROUTE,
      handler: ({ params, query }, h) =>
        unreadableAs502(h, () =>
          fetched(layer(), repoOf(params), query as ItemQuery),
        ),
    },
  ];
}

function repoOf(params: Request["params"]): string {
  const { owner, repo } = params as z.infer<typeof RepoParams>;

  return `${owner}/${repo}`;
}

/** A layer that could not be read is a 502, never an empty answer. */
async function unreadableAs502(
  h: ResponseToolkit,
  read: () => Promise<object>,
) {
  try {
    return h.response(await read());
  } catch (err) {
    return h
      .response({
        error: `the knowledge layer could not be read: ${errorMessage(err)}`,
      })
      .code(502);
  }
}

/** A search of one kind keeps that kind's hits only; the store behind a repository holds every kind, so a page may come back shorter than its limit. */
async function searched(
  knowledge: KnowledgeLayer,
  repo: string,
  { query, kind, limit, offset }: SearchQuery,
): Promise<z.infer<typeof SearchAnswerSchema>> {
  const answer = await knowledge.search({ repo }, query, {
    kinds: kind ? [kind] : KINDS,
    window: { topK: limit, offset },
  });

  if (answer.status === "not_set_up") {
    return { status: "not_set_up", hits: [], has_more: false };
  }

  return {
    status: "ok",
    hits: ofKind(answer.hits, kind).map(wireHit),
    has_more: answer.hasMore,
  };
}

function ofKind(hits: KnowledgeHit[], kind: KnowledgeKind | undefined) {
  return hits.filter((hit) => !kind || hit.kind === kind);
}

function wireHit({ kind, key, text, score, seq }: KnowledgeHit) {
  return { kind, key, text, score, seq };
}

async function fetched(
  knowledge: KnowledgeLayer,
  repo: string,
  { kind, key }: ItemQuery,
): Promise<z.infer<typeof ItemAnswerSchema>> {
  const answer = await knowledge.fetch({ repo }, kind, key);

  if (answer.status === "failed") {
    throw new Error(answer.error);
  }

  return {
    status: answer.status,
    content: answer.status === "found" ? answer.content : null,
  };
}
