import { describe, it, expect, beforeEach, vi } from "vitest";
import type {
  KnowledgeFetch,
  KnowledgeHit,
  KnowledgeKind,
  KnowledgeScope,
  KnowledgeSearchOptions,
} from "@re-cinq/lore-shared/project/knowledge/knowledge-port.js";

const REPO = "re-cinq/lore";

const world = {
  hasLayer: true,
  setUp: true,
  searchFails: false,
  hasMore: false,
  hits: [] as KnowledgeHit[],
  item: { status: "not_found" } as KnowledgeFetch,
  searched: [] as {
    scope: KnowledgeScope;
    query: string;
    options: KnowledgeSearchOptions;
  }[],
  fetched: [] as { scope: KnowledgeScope; kind: KnowledgeKind; key: string }[],
};

const layer = {
  holds: async () => [],
  search: async (
    scope: KnowledgeScope,
    query: string,
    options: KnowledgeSearchOptions,
  ) => {
    world.searched.push({ scope, query, options });

    if (world.searchFails) {
      return Promise.reject(new Error("connection terminated"));
    }

    return world.setUp
      ? {
          status: "ok",
          store: "kb-1",
          hits: world.hits,
          hasMore: world.hasMore,
        }
      : { status: "not_set_up" };
  },
  fetch: async (scope: KnowledgeScope, kind: KnowledgeKind, key: string) => {
    world.fetched.push({ scope, kind, key });

    return world.item;
  },
};

vi.mock("../../../work/knowledge/knowledge-layer.js", () => ({
  knowledgeLayerFor: () => (world.hasLayer ? layer : null),
}));

import { buildServer } from "../../../app/build-server.js";
import {
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const get = (path: string, headers: Record<string, string> = AUTH) =>
  buildServer(() => ({ query: async () => ({ rows: [] }) }) as never).inject({
    method: "GET",
    url: `/api/repos/${REPO}/knowledge/${path}`,
    headers,
  });

const answerOf = async (path: string) => {
  const res = await get(path);

  return { status: res.statusCode, body: JSON.parse(res.payload) };
};

const DOC: KnowledgeHit = {
  kind: "docs",
  key: "doc:specs/webhooks/spec.md",
  text: "Webhooks are retried three times",
  score: 0.9,
  seq: 2,
};
const ISSUE: KnowledgeHit = {
  kind: "issues",
  key: "issue:12",
  text: "Issue: #12 retry webhooks",
  score: 0.7,
  seq: 0,
};
const UNLABELLED: KnowledgeHit = {
  kind: null,
  key: null,
  text: "a passage Lore stored under no kind",
  score: 0.5,
  seq: 0,
};

const ALL_KINDS = [
  "docs",
  "coverage",
  "history",
  "issues",
  "memories",
  "episodes",
];

describe("GET /api/repos/{owner}/{repo}/knowledge", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    Object.assign(world, {
      hasLayer: true,
      setUp: true,
      searchFails: false,
      hasMore: false,
      hits: [DOC, ISSUE, UNLABELLED],
      item: { status: "not_found" },
      searched: [],
      fetched: [],
    });
  });

  describe("search", () => {
    it("returns the docs hit, the issues hit and the unlabelled hit in the layer's order for a search of every kind", async () => {
      expect(await answerOf("search?query=retry%20webhooks")).toEqual({
        status: 200,
        body: {
          status: "ok",
          hits: [DOC, ISSUE, UNLABELLED],
          has_more: false,
        },
      });
    });

    it("searches re-cinq/lore's store for every kind, the first 10 hits, when no kind, limit or offset is given", async () => {
      await get("search?query=retry%20webhooks");

      expect(world.searched).toEqual([
        {
          scope: { repo: REPO },
          query: "retry webhooks",
          options: { kinds: ALL_KINDS, window: { topK: 10, offset: 0 } },
        },
      ]);
    });

    it("searches for issues from hit 20, 5 at a time, and returns only #12 for kind=issues&limit=5&offset=20", async () => {
      const answer = await answerOf(
        "search?query=retry&kind=issues&limit=5&offset=20",
      );

      expect({ answer, searched: world.searched }).toEqual({
        answer: {
          status: 200,
          body: { status: "ok", hits: [ISSUE], has_more: false },
        },
        searched: [
          {
            scope: { repo: REPO },
            query: "retry",
            options: { kinds: ["issues"], window: { topK: 5, offset: 20 } },
          },
        ],
      });
    });

    it("returns has_more true when the layer holds a next window", async () => {
      world.hasMore = true;

      expect((await answerOf("search?query=retry")).body.has_more).toBe(true);
    });

    it("drops the store id and any field the layer adds to a hit", async () => {
      world.hits = [{ ...DOC, sourceId: "src-1" } as KnowledgeHit];

      expect((await answerOf("search?query=retry")).body).toEqual({
        status: "ok",
        hits: [DOC],
        has_more: false,
      });
    });

    it("returns not_set_up with no hits when the layer holds nothing of the repo", async () => {
      world.setUp = false;

      expect(await answerOf("search?query=retry")).toEqual({
        status: 200,
        body: { status: "not_set_up", hits: [], has_more: false },
      });
    });

    it("returns not_set_up when the deployment has no knowledge layer", async () => {
      world.hasLayer = false;

      expect((await answerOf("search?query=retry")).body.status).toBe(
        "not_set_up",
      );
    });

    it("answers 502 naming the failure when the layer's search fails, not an empty page", async () => {
      world.searchFails = true;

      expect(await answerOf("search?query=retry")).toEqual({
        status: 502,
        body: {
          error: "the knowledge layer could not be read: connection terminated",
        },
      });
    });

    it.each([
      ["a missing query", "search?kind=docs"],
      ["an empty query", "search?query="],
      ["the unknown kind code", "search?query=retry&kind=code"],
      ["limit=51", "search?query=retry&limit=51"],
      ["limit=0", "search?query=retry&limit=0"],
      ["offset=-1", "search?query=retry&offset=-1"],
      ["offset=60 with limit=50", "search?query=retry&limit=50&offset=60"],
      ["limit=1.5", "search?query=retry&limit=1.5"],
      ["limit=abc", "search?query=retry&limit=abc"],
      ["offset=0.5", "search?query=retry&offset=0.5"],
    ])("answers 400 for %s and searches nothing", async (_name, path) => {
      const res = await get(path);

      expect({ status: res.statusCode, searched: world.searched }).toEqual({
        status: 400,
        searched: [],
      });
    });

    it("searches up to hit 100 for limit=50&offset=50", async () => {
      expect(
        (await get("search?query=retry&limit=50&offset=50")).statusCode,
      ).toBe(200);
    });

    it("answers 401 without a token and searches nothing", async () => {
      const res = await get("search?query=retry", {});

      expect({ status: res.statusCode, searched: world.searched }).toEqual({
        status: 401,
        searched: [],
      });
    });
  });

  describe("items", () => {
    it("returns the content of doc:specs/webhooks/spec.md read from re-cinq/lore's docs", async () => {
      world.item = { status: "found", content: "# Webhooks" };

      const answer = await answerOf(
        "items?kind=docs&key=doc%3Aspecs%2Fwebhooks%2Fspec.md",
      );

      expect({ answer, fetched: world.fetched }).toEqual({
        answer: {
          status: 200,
          body: { status: "found", content: "# Webhooks" },
        },
        fetched: [
          {
            scope: { repo: REPO },
            kind: "docs",
            key: "doc:specs/webhooks/spec.md",
          },
        ],
      });
    });

    it("returns not_found with null content for an item the layer does not hold", async () => {
      expect(await answerOf("items?kind=issues&key=issue%3A99")).toEqual({
        status: 200,
        body: { status: "not_found", content: null },
      });
    });

    it("returns not_set_up with null content when the layer holds no issues of the repo", async () => {
      world.item = { status: "not_set_up" };

      expect((await answerOf("items?kind=issues&key=issue%3A12")).body).toEqual(
        { status: "not_set_up", content: null },
      );
    });

    it("returns not_set_up for an item when the deployment has no knowledge layer", async () => {
      world.hasLayer = false;

      expect((await answerOf("items?kind=docs&key=doc%3Aa")).body.status).toBe(
        "not_set_up",
      );
    });

    it("answers 502 naming the failure when the layer could not be read", async () => {
      world.item = { status: "failed", error: "utopia answered 503" };

      expect(await answerOf("items?kind=docs&key=doc%3Aa")).toEqual({
        status: 502,
        body: {
          error: "the knowledge layer could not be read: utopia answered 503",
        },
      });
    });

    it.each([
      ["a missing kind", "items?key=doc%3Aa"],
      ["the unknown kind code", "items?kind=code&key=a"],
      ["a missing key", "items?kind=docs"],
      ["an empty key", "items?kind=docs&key="],
    ])("answers 400 for %s and fetches nothing", async (_name, path) => {
      const res = await get(path);

      expect({ status: res.statusCode, fetched: world.fetched }).toEqual({
        status: 400,
        fetched: [],
      });
    });

    it("answers 401 without a token and fetches nothing", async () => {
      const res = await get("items?kind=docs&key=doc%3Aa", {});

      expect({ status: res.statusCode, fetched: world.fetched }).toEqual({
        status: 401,
        fetched: [],
      });
    });
  });
});
