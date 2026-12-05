// The fake Lore's routes over what the knowledge layer holds of one repository: a search by words and one item by its kind and key.

import { enforceTrue } from "../lore-error.js";
import { refuse } from "./refusal.js";
import { REPO, repoOf, route, scoreOf } from "./route.js";
import { KNOWLEDGE_KINDS, type KnowledgeKind } from "./seed.js";
import type { RepoState } from "./state.js";

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;
const LAST_HIT = 100;

function kindOf(query: URLSearchParams): KnowledgeKind | null {
  const kind = query.get("kind") as KnowledgeKind | null;

  enforceTrue(
    kind === null || KNOWLEDGE_KINDS.includes(kind),
    refuse(400),
    `unknown kind ${kind}`,
  );

  return kind;
}

interface Window {
  limit: number;
  offset: number;
}

function windowOf(query: URLSearchParams): Window {
  const limit = wholeNumber(query, "limit", DEFAULT_LIMIT);
  const offset = wholeNumber(query, "offset", 0);

  enforceTrue(
    limit >= 1 && limit <= MAX_LIMIT && offset >= 0,
    refuse(400),
    `limit is 1 to ${MAX_LIMIT} and offset is 0 or more`,
  );
  enforceTrue(
    offset + limit <= LAST_HIT,
    refuse(400),
    `offset + limit reaches past hit ${LAST_HIT}`,
  );

  return { limit, offset };
}

function wholeNumber(query: URLSearchParams, name: string, fallback: number) {
  const value = Number(query.get(name) ?? fallback);

  enforceTrue(
    Number.isInteger(value),
    refuse(400),
    `${name} must be a whole number`,
  );

  return value;
}

type Stored = NonNullable<RepoState["knowledge"]>[number];

/** The stored items that hold a word of the query, best first, as hits. */
function matching(stored: Stored[], query: string, kind: KnowledgeKind | null) {
  return stored
    .filter((held) => kind === null || held.kind === kind)
    .map(({ content, ...held }) => ({
      ...held,
      text: content,
      score: scoreOf(query, content),
      seq: 0,
    }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score);
}

function pageOf<Hit>(hits: Hit[], { limit, offset }: Window) {
  return {
    status: "ok" as const,
    hits: hits.slice(offset, offset + limit),
    has_more: hits.length > offset + limit,
  };
}

export const knowledgeRoutes = [
  route("get", `${REPO}/knowledge/search`, (call) => {
    const query = call.query.get("query");
    const kind = kindOf(call.query);

    windowOf(call.query);
    enforceTrue(query, refuse(400), "query is required");
    const { knowledge } = repoOf(call);

    return knowledge === null
      ? { status: "not_set_up", hits: [], has_more: false }
      : pageOf(matching(knowledge, query, kind), windowOf(call.query));
  }),
  route("get", `${REPO}/knowledge/items`, (call) => {
    const kind = kindOf(call.query);
    const key = call.query.get("key");

    enforceTrue(kind, refuse(400), "kind is required");
    enforceTrue(key, refuse(400), "key is required");
    const { knowledge } = repoOf(call);

    if (knowledge === null) {
      return { status: "not_set_up", content: null };
    }
    const held = knowledge.find(
      (stored) => stored.kind === kind && stored.key === key,
    );

    return held
      ? { status: "found", content: held.content }
      : { status: "not_found", content: null };
  }),
];
