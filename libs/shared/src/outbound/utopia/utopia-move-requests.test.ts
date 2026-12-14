import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { UtopiaError, utopiaClientFrom } from "./utopia-client.js";

const seen: string[] = [];
let server: Server;
let baseUrl: string;
let bound: Record<string, unknown>[];
let listedTotal: number | undefined;

const BOUND = { phrase: "covers", marks: null, property: "covers" };

const binding = (index: number) => ({
  id: `b-${index}`,
  phrase: "covers",
  subject_class: "test",
  object_class: "source_file",
  status: "bound",
  property: "covers",
  direction: index % 2 === 0 ? "reverse" : "forward",
  marks: null,
  statement_count: 3,
});

const FIXED: Record<string, [number, unknown]> = {
  "POST /api/v1/kbs/kb-1/review/alignment/phrases/b-held": [
    422,
    { code: "relation_written_as_edges", error: "an edge set holds it" },
  ],
  "GET /api/v1/kbs/kb-1/jobs/queue": [
    200,
    { queued: 2, scheduled: 1, running: 4, kinds: [] },
  ],
  "GET /api/v1/kbs/kb-1/ontology": [
    200,
    {
      entity_types: [],
      relation_types: [{ id: "rt-7", key: "covers", label: "covers" }],
    },
  ],
  "GET /api/v1/kbs/kb-1/ontology/relation-types/rt-7/facts": [
    200,
    { facts: [], total: 41 },
  ],
};

function answer(method: string, url: URL, body: string): [number, unknown] {
  const path = `${method} ${url.pathname}`;

  if (path === "GET /api/v1/kbs/kb-1/review/alignment/phrases") {
    return [200, pageOf(url.searchParams)];
  }

  if (path in FIXED) {
    return FIXED[path];
  }

  return path.startsWith("POST /api/v1/kbs/kb-1/review/alignment/phrases/")
    ? [202, { ok: true, job_id: "job-1", status: JSON.parse(body) }]
    : [404, { error: "no such route" }];
}

function pageOf(query: URLSearchParams) {
  const offset = Number(query.get("offset"));
  const limit = Number(query.get("limit"));

  return {
    bindings: bound.slice(offset, offset + limit),
    total: listedTotal ?? bound.length,
  };
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";

    req.on("data", (chunk) => (body += String(chunk)));
    req.on("end", () => {
      const url = new URL(req.url ?? "", "http://utopia.test");
      const [status, json] = answer(req.method ?? "", url, body);

      seen.push(
        `${req.method} ${req.url} ${req.headers.authorization} ${body}`.trim(),
      );
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  seen.length = 0;
  bound = [binding(1), binding(2)];
  listedTotal = undefined;
});

const session = () =>
  utopiaClientFrom({ UTOPIA_API_URL: baseUrl }).withCredential("utp_pat_1");

describe("the calls that move a relation of a knowledge base", () => {
  it("lists the 2 phrases bound to covers in kb-1 with the id, direction and marks each decision takes", async () => {
    expect(await session().phrasesBoundTo("kb-1", "covers")).toEqual([
      { ...BOUND, id: "b-1", direction: "forward" },
      { ...BOUND, id: "b-2", direction: "reverse" },
    ]);
    expect(seen).toEqual([
      "GET /api/v1/kbs/kb-1/review/alignment/phrases?property=covers&limit=500&offset=0 Bearer utp_pat_1",
    ]);
  });

  it("lists the signatures of the phrase covers, bound or not, each with the property it stands bound to now", async () => {
    bound = [binding(1), { ...binding(2), status: "none", property: null }];

    expect(await session().phrasesNamed("kb-1", "covers")).toEqual([
      { ...BOUND, id: "b-1", direction: "forward" },
      { ...BOUND, id: "b-2", direction: "reverse", property: null },
    ]);
    expect(seen).toEqual([
      "GET /api/v1/kbs/kb-1/review/alignment/phrases?phrase=covers&limit=500&offset=0 Bearer utp_pat_1",
    ]);
  });

  it("reads all 501 phrases bound to covers in two pages of 500", async () => {
    bound = Array.from({ length: 501 }, (_, index) => binding(index));
    const found = await session().phrasesBoundTo("kb-1", "covers");

    expect([found.length, found.at(-1)?.id, seen.length]).toEqual([
      501,
      "b-500",
      2,
    ]);
    expect(seen[1]).toContain("limit=500&offset=500");
  });

  it("throws instead of asking for ever when Utopia names 5 phrases of covers and lists 2", async () => {
    listedTotal = 5;

    await expect(session().phrasesBoundTo("kb-1", "covers")).rejects.toThrow(
      "Utopia listed 2 of 5 phrases of covers",
    );
  });

  it("unbinds b-1 with an empty decision and binds it again to covers, reverse", async () => {
    await session().decidePhrase("kb-1", "b-1", {});
    await session().decidePhrase("kb-1", "b-1", {
      property: "covers",
      direction: "reverse",
    });

    expect(seen).toEqual([
      "POST /api/v1/kbs/kb-1/review/alignment/phrases/b-1 Bearer utp_pat_1 {}",
      'POST /api/v1/kbs/kb-1/review/alignment/phrases/b-1 Bearer utp_pat_1 {"property":"covers","direction":"reverse"}',
    ]);
  });

  it("throws Utopia's 422 relation_written_as_edges for a binding an edge set still holds", async () => {
    const refused = await session()
      .decidePhrase("kb-1", "b-held", { property: "covers" })
      .catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(UtopiaError);
    expect([
      (refused as UtopiaError).status,
      (refused as UtopiaError).body.includes("relation_written_as_edges"),
    ]).toEqual([422, true]);
  });

  it("counts kb-1's 2 queued, 1 scheduled and 4 running jobs as 7 pending", async () => {
    expect(await session().pendingJobs("kb-1")).toBe(7);
  });

  it("counts the 41 facts of covers that come from statements, finding the relation rt-7 by its key", async () => {
    expect(
      await session().relationFactCount("kb-1", "covers", "statement"),
    ).toBe(41);
    expect(seen).toEqual([
      "GET /api/v1/kbs/kb-1/ontology Bearer utp_pat_1",
      "GET /api/v1/kbs/kb-1/ontology/relation-types/rt-7/facts?origin=statement&per=1 Bearer utp_pat_1",
    ]);
  });

  it("reads kb-1's ontology once for two counts of covers by one client", async () => {
    const client = session();

    await client.relationFactCount("kb-1", "covers", "statement");
    await client.relationFactCount("kb-1", "covers", "edge_set");

    expect(seen).toEqual([
      "GET /api/v1/kbs/kb-1/ontology Bearer utp_pat_1",
      "GET /api/v1/kbs/kb-1/ontology/relation-types/rt-7/facts?origin=statement&per=1 Bearer utp_pat_1",
      "GET /api/v1/kbs/kb-1/ontology/relation-types/rt-7/facts?origin=edge_set&per=1 Bearer utp_pat_1",
    ]);
  });

  it("reads kb-1's ontology again for decided_by after the lookup that did not find it", async () => {
    const client = session();
    const count = () =>
      client.relationFactCount("kb-1", "decided_by", "edge_set").catch(String);

    await count();
    await count();

    expect(seen).toEqual([
      "GET /api/v1/kbs/kb-1/ontology Bearer utp_pat_1",
      "GET /api/v1/kbs/kb-1/ontology Bearer utp_pat_1",
    ]);
  });

  it("throws for decided_by, a relation kb-1's ontology does not hold", async () => {
    await expect(
      session().relationFactCount("kb-1", "decided_by", "edge_set"),
    ).rejects.toThrow("the knowledge base has no relation decided_by");
  });
});
