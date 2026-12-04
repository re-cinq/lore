import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { enforceTrue } from "../../../lib/enforce.js";
import {
  utopiaReadsFrom,
  type UtopiaReads,
} from "../../utopia/utopia-reads.js";
import type { KnowledgeKind, KnowledgeScope } from "./knowledge-port.js";
import {
  utopiaKnowledge,
  type UtopiaSourceLocator,
  type UtopiaSourceRef,
} from "./knowledge-utopia.js";

const REPO = { repo: "re-cinq/lore" };
const BY_KEY =
  "/api/v1/kbs/kb-1/sources/docs-1/documents/by-external-id?external_id=";

const chunk = (
  sourceId: string | null,
  externalId: string | null,
  seq = 0,
) => ({
  id: `c-${externalId}-${seq}`,
  document_id: `d-${externalId}`,
  seq,
  text: `text of ${externalId}`,
  filename: String(externalId),
  source_id: sourceId,
  external_id: externalId,
  score: 0.5 - seq / 10,
  bm25_rank: 1,
  vector_rank: null,
});

const SEARCH_PAGE = JSON.stringify({
  results: [
    chunk("docs-1", "doc:specs/a/spec.md"),
    chunk("cov-1", "code:src/a.ts", 1),
    chunk("someone-elses", "doc:other.md"),
    chunk(null, null),
  ],
  has_more: true,
  vector_used: true,
});

const STORED = JSON.stringify({
  id: "d1",
  external_id: "doc:specs/a/spec.md",
  filename: "spec.md",
  status: "ready",
  doc_time: null,
  version: 3,
  content: "# A\n\nThe whole spec.",
});

const ROUTES: Record<string, () => [number, string]> = {
  "POST /api/v1/kbs/kb-1/search": () => [200, SEARCH_PAGE],
  "POST /api/v1/kbs/kb-mem/search": () => [200, SEARCH_PAGE],
  "POST /api/v1/kbs/kb-down/search": () => [503, '{"error":"down"}'],
  [`GET ${BY_KEY}doc%3Aspecs%2Fa%2Fspec.md`]: () => [200, STORED],
  [`GET ${BY_KEY}doc%3Abroken.md`]: () => [500, '{"error":"boom"}'],
};

interface Seen {
  method: string;
  url: string;
  body: string;
}

const seen: Seen[] = [];
let server: Server;
let reads: UtopiaReads;

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = "";

    req.on("data", (part) => (body += String(part)));
    req.on("end", () => resolve(body));
  });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await readBody(req);

    seen.push({ method: req.method ?? "", url: req.url ?? "", body });
    const route = ROUTES[`${req.method} ${req.url}`];
    const [status, payload] = route ? route() : [404, '{"error":"Not found"}'];

    res.setHeader("content-type", "application/json");
    res.statusCode = status;
    res.end(payload);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();

  enforceTrue(
    !(addr === null || typeof addr === "string"),
    Error,
    "no server address",
  );
  const configured = utopiaReadsFrom(
    {
      UTOPIA_API_URL: `http://127.0.0.1:${addr.port}/`,
      UTOPIA_TOKEN: "utp_pat_1",
    },
    { retryDelayMs: 1 },
  );

  enforceTrue(configured, Error, "reads not configured");
  reads = configured;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  seen.length = 0;
});

const SOURCES: Partial<Record<KnowledgeKind, UtopiaSourceRef>> = {
  docs: { kbId: "kb-1", sourceId: "docs-1" },
  coverage: { kbId: "kb-1", sourceId: "cov-1" },
  memories: { kbId: "kb-mem", sourceId: "mem-1" },
};

const locate: UtopiaSourceLocator = async (scope: KnowledgeScope, kind) =>
  "repo" in scope ? (SOURCES[kind] ?? null) : null;

const window = { topK: 50, offset: 0 };

describe("utopiaKnowledge", () => {
  it("holds docs, coverage and memories for re-cinq/lore and nothing for the org", async () => {
    const layer = utopiaKnowledge(reads, locate);

    expect({
      repo: await layer.holds(REPO),
      org: await layer.holds({ org: true }),
    }).toEqual({ repo: ["docs", "coverage", "memories"], org: [] });
  });

  it("searches kb-1 for docs and coverage and answers each hit with its kind and key, another source's hit with none", async () => {
    const answer = await utopiaKnowledge(reads, locate).search(REPO, "mirror", {
      kinds: ["docs", "coverage"],
      window: { topK: 50, offset: 50 },
    });

    expect({ seen, answer }).toEqual({
      seen: [
        {
          method: "POST",
          url: "/api/v1/kbs/kb-1/search",
          body: JSON.stringify({ q: "mirror", top_k: 50, offset: 50 }),
        },
      ],
      answer: {
        status: "ok",
        store: "kb-1",
        hasMore: true,
        hits: [
          {
            kind: "docs",
            key: "doc:specs/a/spec.md",
            text: "text of doc:specs/a/spec.md",
            score: 0.5,
            seq: 0,
          },
          {
            kind: "coverage",
            key: "code:src/a.ts",
            text: "text of code:src/a.ts",
            score: 0.4,
            seq: 1,
          },
          {
            kind: null,
            key: "doc:other.md",
            text: "text of doc:other.md",
            score: 0.5,
            seq: 0,
          },
          { kind: null, key: null, text: "text of null", score: 0.5, seq: 0 },
        ],
      },
    });
  });

  it("searches kb-mem, the store of the first asked kind the repo holds, when it holds no episodes", async () => {
    await utopiaKnowledge(reads, locate).search(REPO, "deploy", {
      kinds: ["episodes", "memories"],
      window,
    });

    expect(seen.map(({ url }) => url)).toEqual(["/api/v1/kbs/kb-mem/search"]);
  });

  it("answers not_set_up without asking Utopia when the scope holds none of the asked kinds", async () => {
    const answer = await utopiaKnowledge(reads, locate).search(
      { org: true },
      "deploy",
      { kinds: ["memories", "episodes"], window },
    );

    expect({ answer, requests: seen.length }).toEqual({
      answer: { status: "not_set_up" },
      requests: 0,
    });
  });

  it("rejects a search Utopia fails", async () => {
    const down = utopiaKnowledge(reads, async () => ({
      kbId: "kb-down",
      sourceId: "docs-1",
    }));

    await expect(
      down.search(REPO, "x", { kinds: ["docs"], window }),
    ).rejects.toThrow(/503/);
  });

  it("fetches doc:specs/a/spec.md from the docs source as found with its whole text", async () => {
    expect(
      await utopiaKnowledge(reads, locate).fetch(
        REPO,
        "docs",
        "doc:specs/a/spec.md",
      ),
    ).toEqual({ status: "found", content: "# A\n\nThe whole spec." });
  });

  it("tells not_found for a key Utopia answers 404 from failed for one it answers 500", async () => {
    const layer = utopiaKnowledge(reads, locate);

    expect({
      missing: await layer.fetch(REPO, "docs", "doc:gone.md"),
      broken: await layer.fetch(REPO, "docs", "doc:broken.md"),
    }).toEqual({
      missing: { status: "not_found" },
      broken: { status: "failed", error: expect.stringContaining("500") },
    });
  });

  it("answers not_set_up for a kind the scope does not hold, asking Utopia nothing", async () => {
    expect({
      fetched: await utopiaKnowledge(reads, locate).fetch(
        REPO,
        "issues",
        "issue:12",
      ),
      requests: seen.length,
    }).toEqual({ fetched: { status: "not_set_up" }, requests: 0 });
  });

  it("answers failed when the source cannot be looked up", async () => {
    const layer = utopiaKnowledge(reads, async () => {
      throw new Error("db down");
    });

    expect(await layer.fetch(REPO, "docs", "doc:a.md")).toEqual({
      status: "failed",
      error: "db down",
    });
  });
});
