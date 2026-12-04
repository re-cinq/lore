import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { IssueRef } from "@re-cinq/lore-shared";
import type {
  KnowledgeHit,
  KnowledgeScope,
  KnowledgeSearchOptions,
} from "@re-cinq/lore-shared/project/knowledge/knowledge-port.js";

const REPO = "re-cinq/lore";

const issue = (number: number, state: IssueRef["state"]): IssueRef => ({
  repo: REPO,
  number,
  title: `Ticket ${number}`,
  state,
  labels: ["priority:p2"],
  url: `https://github.com/${REPO}/issues/${number}`,
});

const ISSUES: Record<number, IssueRef> = {
  12: issue(12, "closed"),
  30: issue(30, "open"),
};

const world = {
  holdsIssues: true,
  searchFails: false,
  hits: [] as KnowledgeHit[],
  searched: [] as { scope: KnowledgeScope; options: KnowledgeSearchOptions }[],
};

vi.mock("../../../outbound/project-boot.js", () => ({
  projectFor: async () => ({
    issues: { get: async (n: number) => ISSUES[n] ?? null },
    settings: {
      record: async () => ({ fullName: REPO }),
    },
  }),
}));
vi.mock("../../../work/knowledge/knowledge-layer.js", () => ({
  knowledgeLayerFor: () => ({
    holds: async () => (world.holdsIssues ? ["issues"] : []),
    search: async (
      scope: KnowledgeScope,
      _query: string,
      options: KnowledgeSearchOptions,
    ) => {
      world.searched.push({ scope, options });

      if (world.searchFails) {
        return Promise.reject(new Error("connection terminated"));
      }

      return world.holdsIssues
        ? { status: "ok", store: "kb-1", hits: world.hits, hasMore: false }
        : { status: "not_set_up" };
    },
    fetch: async () => ({ status: "not_found" }),
  }),
}));

import { buildServer } from "../../../app/build-server.js";
import {
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const get = (query: string) =>
  buildServer(() => ({ query: async () => ({ rows: [] }) }) as never).inject({
    method: "GET",
    url: `/api/repos/${REPO}/tickets/search?${query}`,
    headers: AUTH,
  });

const hit = (number: number, score: number): KnowledgeHit => ({
  kind: "issues",
  key: `issue:${number}`,
  text: `Issue: #${number} in ${REPO}`,
  score,
  seq: 0,
});

describe("GET /api/repos/{owner}/{repo}/tickets/search", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    world.holdsIssues = true;
    world.searchFails = false;
    world.hits = [hit(30, 0.4), hit(12, 0.9)];
    world.searched = [];
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns closed #12 then open #30 with GitHub's state, title and labels", async () => {
    const res = await get("query=search%20tickets");

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.payload)).toEqual({
      tickets: [
        {
          number: 12,
          title: "Ticket 12",
          state: "closed",
          labels: ["priority:p2"],
          url: `https://github.com/${REPO}/issues/12`,
          score: 0.9,
          excerpt: `Issue: #12 in ${REPO}`,
        },
        expect.objectContaining({ number: 30, state: "open" }),
      ],
    });
  });

  it("returns only open #30 for state=open", async () => {
    const res = await get("query=search&state=open");

    expect(JSON.parse(res.payload)).toMatchObject({
      tickets: [{ number: 30 }],
    });
  });

  it("returns one ticket for limit=1", async () => {
    const res = await get("query=search&limit=1");

    expect(JSON.parse(res.payload)).toMatchObject({
      tickets: [{ number: 12 }],
    });
  });

  it("searches the issues of re-cinq/lore's own store, the first 50 hits", async () => {
    await get("query=search");

    expect(world.searched).toEqual([
      {
        scope: { repo: REPO },
        options: { kinds: ["issues"], window: { topK: 50, offset: 0 } },
      },
    ]);
  });

  it("returns no tickets and a note when the knowledge layer holds no issues of the repo", async () => {
    world.holdsIssues = false;

    const res = await get("query=search");

    expect(JSON.parse(res.payload)).toEqual({
      tickets: [],
      notes: [`search_tickets: ${REPO} has no Utopia base`],
    });
  });

  it("answers 500 and no tickets when the knowledge layer's search fails, not a note that the repo has no base", async () => {
    world.searchFails = true;

    const res = await get("query=search");

    expect({ status: res.statusCode, tickets: res.result }).toMatchObject({
      status: 500,
    });
    expect(JSON.stringify(res.result)).not.toContain("has no Utopia base");
  });

  it("drops a hit whose issue GitHub no longer has", async () => {
    world.hits = [hit(99, 0.99), hit(30, 0.4)];

    const res = await get("query=search");

    expect(JSON.parse(res.payload)).toMatchObject({
      tickets: [{ number: 30 }],
    });
  });

  it("answers 400 for a missing query", async () => {
    const res = await get("state=open");

    expect(res.statusCode).toBe(400);
  });
});
