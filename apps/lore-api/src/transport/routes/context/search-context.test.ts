import { describe, it, expect, beforeEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

vi.mock("@re-cinq/lore-server-core/platform/db.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@re-cinq/lore-server-core/platform/db.js")
  >()),
  hybridSearch: vi.fn(),
}));

vi.mock("../../../work/knowledge/knowledge-layer.js", () => ({
  knowledgeLayerFor: vi.fn(),
}));

import { hybridSearch } from "@re-cinq/lore-server-core/platform/db.js";
import {
  NO_KNOWLEDGE_LAYER,
  type KnowledgeHit,
} from "@re-cinq/lore-shared/project/knowledge/knowledge-port.js";
import { knowledgeLayerFor } from "../../../work/knowledge/knowledge-layer.js";

const hit = (content: string, score: number, file_path?: string) => ({
  id: content,
  content,
  metadata: file_path ? { file_path } : {},
  rrf_score: score,
});

const get = (url: string) =>
  buildServer(() => makePool() as never).inject({
    method: "GET",
    url,
    headers: AUTH,
  });

describe("GET /api/search-context", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    vi.mocked(hybridSearch).mockReset();
    vi.mocked(knowledgeLayerFor).mockReturnValue(null);
    delete process.env.UTOPIA_API_URL;
    delete process.env.UTOPIA_TOKEN;
  });

  const installWithUtopia = () => {
    process.env.UTOPIA_API_URL = "https://utopia.example";
    process.env.UTOPIA_TOKEN = "utp_pat_x";
  };

  const mirrorWithHits = (hits: KnowledgeHit[]) => {
    vi.mocked(knowledgeLayerFor).mockReturnValue({
      ...NO_KNOWLEDGE_LAYER,
      holds: async (scope) =>
        "repo" in scope && scope.repo === "o/r" ? ["docs"] : [],
      search: async (scope, _query, { kinds }) =>
        "repo" in scope && scope.repo === "o/r" && kinds.includes("docs")
          ? { status: "ok", store: "kb-1", hits, hasMore: false }
          : { status: "not_set_up" },
    });
  };
  const docHit = (path: string, score: number, text: string): KnowledgeHit => ({
    kind: "docs",
    key: `doc:${path}`,
    seq: 0,
    score,
    text,
  });

  it("answers a natural-language query with scored passages carrying their source path", async () => {
    vi.mocked(hybridSearch).mockResolvedValue([
      hit(
        "auto-merge squashes when every path matches",
        0.031,
        "adrs/ADR-016.md",
      ),
    ]);

    const res = await get(
      "/api/search-context?query=how%20does%20auto-merge%20decide%20to%20squash&backend=lore",
    );

    expect({ status: res.statusCode, body: res.result }).toEqual({
      status: 200,
      body: {
        results: [
          {
            content: "auto-merge squashes when every path matches",
            score: 0.031,
            source_path: "adrs/ADR-016.md",
          },
        ],
      },
    });
  });

  it("sends 0.0163 as a number when pg hands back the numeric as a string", async () => {
    vi.mocked(hybridSearch).mockResolvedValue([
      {
        id: "c1",
        content: "auto-merge squashes",
        metadata: {},
        rrf_score: "0.01639344262295081967" as unknown as number,
      },
    ]);

    const res = await get("/api/search-context?query=auto-merge&backend=lore");
    const [first] = (res.result as { results: { score: number }[] }).results;

    expect(typeof first.score).toBe("number");
  });

  it("retries a provisioned team schema's miss against org_shared", async () => {
    vi.mocked(hybridSearch)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([hit("org-wide convention", 0.02)]);

    const res = await get(
      "/api/search-context?query=conventions&team=platform&backend=lore",
    );

    expect({
      schemas: vi.mocked(hybridSearch).mock.calls.map((c) => c[1]),
      body: res.result,
    }).toEqual({
      schemas: ["platform", "org_shared"],
      body: {
        results: [
          { content: "org-wide convention", score: 0.02, source_path: null },
        ],
      },
    });
  });

  it("refuses an empty query with 400 before searching", async () => {
    const res = await get("/api/search-context?query=");

    expect({
      status: res.statusCode,
      searched: vi.mocked(hybridSearch).mock.calls.length,
    }).toEqual({ status: 400, searched: 0 });
  });

  it("answers Lore's passages and no note for a request that names no backend on an install without Utopia", async () => {
    vi.mocked(hybridSearch).mockResolvedValue([hit("deploy on Friday", 0.03)]);

    const res = await get("/api/search-context?query=deploys&repo=o/r");

    expect(res.result).toEqual({
      results: [
        { content: "deploy on Friday", score: 0.03, source_path: null },
      ],
    });
  });

  it("answers no passages and a no-reader note when the request names no repo on an install with Utopia, without searching Lore", async () => {
    installWithUtopia();
    const res = await get("/api/search-context?query=deploys");

    expect({
      body: res.result,
      searched: vi.mocked(hybridSearch).mock.calls.length,
    }).toEqual({
      body: { results: [], notes: ["search_context: no Utopia reader yet"] },
      searched: 0,
    });
  });

  it("answers the repo's docs-source documents scored so the best is 1 for repo=o/r with no backend on an install with Utopia", async () => {
    installWithUtopia();
    mirrorWithHits([
      docHit("adrs/ADR-016.md", 0.8, "two keys"),
      docHit("docs/deploy.md", 0.4, "deploy on Friday"),
    ]);

    const res = await get("/api/search-context?query=deploys&repo=o/r");

    expect({
      body: res.result,
      searched: vi.mocked(hybridSearch).mock.calls.length,
    }).toEqual({
      body: {
        results: [
          {
            content: "two keys",
            score: 1,
            source_path: "adrs/ADR-016.md",
            backend: "utopia",
          },
          {
            content: "deploy on Friday",
            score: 0.5,
            source_path: "docs/deploy.md",
            backend: "utopia",
          },
        ],
      },
      searched: 0,
    });
  });

  it("answers the no-reader note for backend=utopia with repo=o/r when the knowledge layer holds no documents of o/r", async () => {
    vi.mocked(knowledgeLayerFor).mockReturnValue(NO_KNOWLEDGE_LAYER);

    const res = await get(
      "/api/search-context?query=deploys&backend=utopia&repo=o/r",
    );

    expect(res.result).toEqual({
      results: [],
      notes: ["search_context: no Utopia reader yet"],
    });
  });

  it("answers the no-reader note for backend=utopia with repo=o/r on a deployment without a knowledge layer", async () => {
    const res = await get(
      "/api/search-context?query=deploys&backend=utopia&repo=o/r",
    );

    expect(res.result).toEqual({
      results: [],
      notes: ["search_context: no Utopia reader yet"],
    });
  });

  it("reads Lore's passages alone for o/r, whose settings name knowledge_layer lore, when the search names no backend on an install with Utopia", async () => {
    installWithUtopia();
    mirrorWithHits([docHit("docs/deploy.md", 0.4, "deploy on Thursday")]);
    vi.mocked(hybridSearch).mockResolvedValue([hit("deploy on Friday", 0.03)]);
    const pool = makePool();

    pool.query.mockImplementation(async (sql: string) => ({
      rows: sql.includes("FROM lore.repos")
        ? [{ settings: { knowledge_layer: "lore" } }]
        : [],
    }));

    const res = await buildServer(() => pool as never).inject({
      method: "GET",
      url: "/api/search-context?query=deploys&repo=o/r",
      headers: AUTH,
    });

    expect(res.result).toEqual({
      results: [
        { content: "deploy on Friday", score: 0.03, source_path: null },
      ],
    });
  });

  it("reads Lore's passages alone for o/r, whose settings name only context_backend lore, and for any repo when the install names LORE_KNOWLEDGE_LAYER lore", async () => {
    installWithUtopia();
    mirrorWithHits([docHit("docs/deploy.md", 0.4, "deploy on Thursday")]);
    vi.mocked(hybridSearch).mockResolvedValue([hit("deploy on Friday", 0.03)]);
    const pinned = makePool();

    pinned.query.mockImplementation(async (sql: string) => ({
      rows: sql.includes("FROM lore.repos")
        ? [{ settings: { context_backend: "lore" } }]
        : [],
    }));
    const search = (pool: unknown) =>
      buildServer(() => pool as never).inject({
        method: "GET",
        url: "/api/search-context?query=deploys&repo=o/r",
        headers: AUTH,
      });
    const byRepo = await search(pinned);

    process.env.LORE_KNOWLEDGE_LAYER = "lore";
    const byInstall = await search(makePool());

    delete process.env.LORE_KNOWLEDGE_LAYER;

    const lore = {
      results: [
        { content: "deploy on Friday", score: 0.03, source_path: null },
      ],
    };

    expect([byRepo.result, byInstall.result]).toEqual([lore, lore]);
  });

  it("answers Lore's passages first, then Utopia's, each labelled, for backend=both with repo=o/r", async () => {
    mirrorWithHits([docHit("docs/deploy.md", 0.4, "deploy on Thursday")]);
    vi.mocked(hybridSearch).mockResolvedValue([hit("deploy on Friday", 0.03)]);

    const res = await get(
      "/api/search-context?query=deploys&backend=both&repo=o/r",
    );

    expect(res.result).toEqual({
      results: [
        {
          content: "deploy on Friday",
          score: 0.03,
          source_path: null,
          backend: "lore",
        },
        {
          content: "deploy on Thursday",
          score: 1,
          source_path: "docs/deploy.md",
          backend: "utopia",
        },
      ],
    });
  });

  it("keeps Lore's passages and answers the no-reader note for backend=both when o/r's settings cannot be read", async () => {
    const searched: string[] = [];

    vi.mocked(knowledgeLayerFor).mockReturnValue({
      ...NO_KNOWLEDGE_LAYER,
      holds: async () => Promise.reject(new Error("connection terminated")),
      search: async (_scope, query) => {
        searched.push(query);

        return { status: "not_set_up" };
      },
    });
    vi.mocked(hybridSearch).mockResolvedValue([hit("deploy on Friday", 0.03)]);

    const res = await get(
      "/api/search-context?query=deploys&backend=both&repo=o/r",
    );

    expect({ status: res.statusCode, body: res.result, searched }).toEqual({
      status: 200,
      body: {
        results: [
          {
            content: "deploy on Friday",
            score: 0.03,
            source_path: null,
            backend: "lore",
          },
        ],
        notes: ["search_context: no Utopia reader yet"],
      },
      searched: [],
    });
  });

  it("answers 500 for backend=utopia when the search of o/r's documents fails", async () => {
    vi.mocked(knowledgeLayerFor).mockReturnValue({
      ...NO_KNOWLEDGE_LAYER,
      holds: async () => ["docs"],
      search: async () => Promise.reject(new Error("utopia answered 503")),
    });

    const res = await get(
      "/api/search-context?query=deploys&backend=utopia&repo=o/r",
    );

    expect(res.statusCode).toBe(500);
  });

  it("answers Lore's passages plus the no-reader note for backend=both without a repo", async () => {
    vi.mocked(hybridSearch).mockResolvedValue([hit("deploy on Friday", 0.03)]);

    const res = await get("/api/search-context?query=deploys&backend=both");

    expect(res.result).toEqual({
      results: [
        {
          content: "deploy on Friday",
          score: 0.03,
          source_path: null,
          backend: "lore",
        },
      ],
      notes: ["search_context: no Utopia reader yet"],
    });
  });

  it("refuses a backend of dgraph with 400", async () => {
    const res = await get("/api/search-context?query=deploys&backend=dgraph");

    expect(res.statusCode).toBe(400);
  });
});
