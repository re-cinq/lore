import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { enforceTrue } from "../../../lib/enforce.js";
import { utopiaReadsFrom } from "../../utopia/utopia-reads.js";
import { UtopiaError } from "../../utopia/utopia-client.js";
import type { EntityFact } from "../../../domain/utopia/read-shapes.js";
import { UtopiaCodeGraph, type CodeGraphReads } from "./utopia-code-graph.js";
import { scopeOf } from "./utopia-scope.js";
import type { CoverageFileEntry } from "./mirrored-docs-pg.js";

const node = (id: string, name: string, typeKey: string) => ({
  id,
  name,
  typeKey,
  typeLabel: null,
  degree: 1,
});

const graphOver = (asked: string[]) =>
  new UtopiaCodeGraph(
    "O/R",
    { kbId: "kb-1", sourceId: "src-cov" },
    {
      records: {
        itemIds: async (_repo, key) => {
          asked.push(`ids ${key}`);

          return [`${key}.lines`, key];
        },
      },
      reads: {
        documentByExternalId: async (_kb, _source, id) => {
          asked.push(`item ${id}`);

          return null;
        },
      },
      graph: {
        entitiesByName: async (_kb, name) => {
          asked.push(`name ${name}`);

          return [
            node("d1", "o/r:src/count.ts#count", "code_definition"),
            node("d2", "o/other:src/count.ts#count", "code_definition"),
            node("f1", "o/r:src/count.ts", "source_file"),
          ];
        },
        entitiesContaining: async (_kb, text) => {
          asked.push(`containing ${text}`);

          return [
            node("d1", "o/r:src/count.ts#count", "code_definition"),
            node("d2", "o/other:src/count.ts#count", "code_definition"),
            node("d3", "o/r:src/count.ts#counter", "code_definition"),
            node("d4", "o/r:src/tally.ts#Tally.count", "code_definition"),
            node("t1", "o/r:src/count.test.ts::#count rounds", "test"),
          ];
        },
        entityDetail: async () => null,
      },
    },
  );

describe("UtopiaCodeGraph", () => {
  it("keeps only o/r's CodeDefinition named count, whatever the repo's case, and asks Utopia for the name once", async () => {
    const asked: string[] = [];
    const graph = graphOver(asked);

    expect({
      first: await graph.entities("count", "CodeDefinition"),
      second: await graph.entities("count", "CodeDefinition"),
      asked,
    }).toEqual({
      first: [{ id: "d1", name: "o/r:src/count.ts#count" }],
      second: [{ id: "d1", name: "o/r:src/count.ts#count" }],
      asked: ["name count"],
    });
  });

  it("finds o/r's definitions of count by the canonical names ending in #count, not counter, Tally.count, another repo's or a test, and asks Utopia once", async () => {
    const asked: string[] = [];
    const graph = graphOver(asked);

    expect({
      first: await graph.definitionsOf("count"),
      second: await graph.definitionsOf("count"),
      asked,
    }).toEqual({
      first: [{ id: "d1", name: "o/r:src/count.ts#count" }],
      second: [{ id: "d1", name: "o/r:src/count.ts#count" }],
      asked: ["containing #count"],
    });
  });

  it("reads only the .lines items of src/a.test.ts for its test lines, and once", async () => {
    const asked: string[] = [];
    const graph = graphOver(asked);

    await graph.testLines("src/a.test.ts");
    await graph.testLines("src/a.test.ts");
    expect(asked).toEqual([
      "ids test:src/a.test.ts",
      "item test:src/a.test.ts.lines",
    ]);
  });

  it("names src/count.ts#count the path of o/r:src/count.ts#count, and nothing for another repo's entity", () => {
    const graph = graphOver([]);

    expect([
      graph.pathOf("o/r:src/count.ts#count"),
      graph.pathOf("o/other:src/count.ts"),
    ]).toEqual(["src/count.ts#count", null]);
  });
});

const fact = (
  direction: EntityFact["direction"],
  predicate: string,
  other: [string, string | null] | null,
): EntityFact => ({
  id: `${direction} ${predicate} ${other?.[0]}`,
  direction,
  predicate,
  otherId: other?.[0] ?? null,
  otherName: other?.[1] ?? null,
  otherType: null,
  value: null,
  recordedAt: "2026-12-08T09:00:00Z",
  documentIds: [],
  qualifiers: [],
});

const FACTS: Record<string, EntityFact[]> = {
  f1: [
    fact("out", "defines", ["d1", "o/r:src/count.ts#count"]),
    fact("in", "covers", ["t1", "o/r:src/a.test.ts::adds"]),
    fact("in", "covers", ["t2", null]),
    fact("in", "covers", ["t1", "o/r:src/a.test.ts::adds"]),
    fact("in", "covers", null),
    fact("out", "covers", ["x1", "o/r:src/x.ts"]),
  ],
  d1: [fact("in", "covers", ["t3", "o/r:src/b.test.ts::counts"])],
  f2: [
    fact("in", "covers", ["ta2", "o/r:src/a.test.ts::adds"]),
    fact("in", "covers", ["tb", "o/r:src/b.test.ts::counts"]),
    fact("in", "covers", ["ta1", "o/r:src/a.test.ts::adds"]),
  ],
};

type Route = "served" | "missing" | "refusing";

const neighboursOver =
  (asked: string[], route: Route) =>
  async (
    _kb: string,
    ids: readonly string[],
    predicate: string,
    direction: string,
  ) => {
    asked.push(`neighbours ${predicate} ${direction} ${ids.join(",")}`);

    if (route === "refusing") {
      throw new UtopiaError(500, "statement timeout");
    }
    const rowsOf = (id: string) =>
      (FACTS[id] ?? []).flatMap((f) =>
        f.predicate === predicate && f.direction === direction && f.otherId
          ? [[f.otherId, { id: f.otherId, name: f.otherName ?? "" }] as const]
          : [],
      );

    return route === "served"
      ? new Map(
          ids.map((id) => [id, [...new Map(rowsOf(id)).values()].reverse()]),
        )
      : null;
  };

const factsGraph = (asked: string[], route: Route | "none") =>
  new UtopiaCodeGraph(
    "o/r",
    { kbId: "kb-1", sourceId: "src-cov" },
    {
      records: { itemIds: async () => [] },
      reads: { documentByExternalId: async () => null },
      graph: {
        entitiesByName: async () => [],
        entitiesContaining: async () => [],
        entityDetail: async (_kb, id) => {
          asked.push(`detail ${id}`);

          return id in FACTS
            ? { entity: node(id, `o/r:${id}`, "source_file"), facts: FACTS[id] }
            : null;
        },
        ...(route === "none"
          ? {}
          : { neighbours: neighboursOver(asked, route) }),
      },
    },
  );

const COVERERS = {
  f1: [
    { id: "t2", name: "" },
    { id: "t1", name: "o/r:src/a.test.ts::adds" },
  ],
  d1: [{ id: "t3", name: "o/r:src/b.test.ts::counts" }],
  d9: [],
};

describe("UtopiaCodeGraph reading neighbours", () => {
  it("asks who covers f1, d1 and d9 in one neighbours read and no detail, t1 once though two facts name it, and nothing for d9, which the base does not hold", async () => {
    const asked: string[] = [];
    const found = await factsGraph(asked, "served").neighboursOf(
      ["f1", "d1", "d9"],
      "covers",
      "in",
    );

    expect({ found: Object.fromEntries(found), asked }).toEqual({
      found: COVERERS,
      asked: ["neighbours covers in f1,d1,d9"],
    });
  });

  it.each(["missing", "none"] as const)(
    "reads who covers f1, d1 and d9 from each entity's detail, with the same answer, when the neighbours read is %s",
    async (route) => {
      const asked: string[] = [];
      const found = await factsGraph(asked, route).neighboursOf(
        ["f1", "d1", "d9"],
        "covers",
        "in",
      );

      expect({
        found: Object.fromEntries(found),
        details: asked.slice(-3),
      }).toEqual({
        found: COVERERS,
        details: ["detail f1", "detail d1", "detail d9"],
      });
    },
  );

  it.each(["served", "missing"] as const)(
    "lists who covers f2 by name and then by id, ta1, ta2 and tb, whether the %s neighbours read or the detail lists them, each in another order",
    async (route) => {
      const found = await factsGraph([], route).neighbours(
        "f2",
        "covers",
        "in",
      );

      expect(found).toEqual([
        { id: "ta1", name: "o/r:src/a.test.ts::adds" },
        { id: "ta2", name: "o/r:src/a.test.ts::adds" },
        { id: "tb", name: "o/r:src/b.test.ts::counts" },
      ]);
    },
  );

  it("asks only d1 when f1's coverers were asked before, and nothing for f1 again, whose definitions are another read", async () => {
    const asked: string[] = [];
    const graph = factsGraph(asked, "served");

    await graph.neighbours("f1", "covers", "in");
    await graph.neighboursOf(["f1", "d1"], "covers", "in");
    await graph.neighbours("f1", "covers", "in");
    expect({
      defined: await graph.neighbours("f1", "defines", "out"),
      asked,
    }).toEqual({
      defined: [{ id: "d1", name: "o/r:src/count.ts#count" }],
      asked: [
        "neighbours covers in f1",
        "neighbours covers in d1",
        "neighbours defines out f1",
      ],
    });
  });

  it("takes f1's coverers from its facts when the graph already read them, and asks the neighbours read for d1 alone", async () => {
    const asked: string[] = [];
    const graph = factsGraph(asked, "served");

    await graph.facts("f1");
    const found = await graph.neighboursOf(["f1", "d1"], "covers", "in");

    expect({ found: Object.fromEntries(found), asked }).toEqual({
      found: { f1: COVERERS.f1, d1: COVERERS.d1 },
      asked: ["detail f1", "neighbours covers in d1"],
    });
  });

  it("fails the read of f1's coverers with the 500 the neighbours read threw, reading no detail in its place", async () => {
    const asked: string[] = [];
    const failure = await factsGraph(asked, "refusing")
      .neighbours("f1", "covers", "in")
      .catch((error: unknown) => error);

    expect({ status: (failure as UtopiaError).status, asked }).toEqual({
      status: 500,
      asked: ["neighbours covers in f1"],
    });
  });
});

const linesItem = (path: string, n: number) => {
  const test = `o/r:${path}::test ${n}`;

  return JSON.stringify({
    e: [[test, "Test"]],
    s: [
      ["l", test, "line_start", null, String(n)],
      ["l", test, "ranges", null, "src/count.ts:1-2"],
      ["l", test, "ranges", null, "src/other.ts#run:3-4"],
    ],
  });
};

const linesIds = (path: string, count: number) =>
  Array.from({ length: count }, (_, n) => `test:${path}#${n}.lines`);

const itemOfId = (id: string | null) => {
  const [, path, n] = /^test:(.+)#(\d+)\.lines$/.exec(id ?? "") ?? [];

  return path ? linesItem(path, Number(n)) : null;
};

const batchOf = (body: string) => {
  const ids: string[] = JSON.parse(body).external_ids;
  const live = ids.filter((id) => !id.includes("gone"));

  return {
    documents: live.map((id) => ({ external_id: id, content: itemOfId(id) })),
    missing: ids.filter((id) => id.includes("gone")),
  };
};

const singleOf = (path: string) => {
  const id = new URL(path, "http://utopia").searchParams.get("external_id");
  const content = id?.includes("gone") ? null : itemOfId(id);

  return content
    ? ([
        200,
        {
          id: `doc-${id}`,
          external_id: id,
          filename: id,
          status: "ready",
          doc_time: null,
          version: 1,
          content,
        },
      ] as const)
    : ([404, { error: "Not found" }] as const);
};

const batchRouteAnswer = (path: string, ids: string[]) => {
  const kb = /^\/api\/v1\/kbs\/(kb-[a-z]+)\//.exec(path)?.[1];
  const answered =
    kb === "kb-new" || (kb === "kb-partial" && ids.length === 200);

  if (answered) {
    return [200, batchOf(JSON.stringify({ external_ids: ids }))] as const;
  }

  return kb === "kb-old"
    ? ([405, { error: "Method not allowed" }] as const)
    : ([404, { error: "Not found" }] as const);
};

describe("UtopiaCodeGraph reading items through Utopia", () => {
  const requests: string[] = [];
  const batched: string[][] = [];
  let server: Server;
  let url = "";

  const bodyOf = (req: IncomingMessage) =>
    new Promise<string>((resolve) => {
      let body = "";

      req.on("data", (chunk) => (body += String(chunk)));
      req.on("end", () => resolve(body));
    });

  const answerOf = (method: string, path: string, body: string) => {
    if (method !== "POST") {
      return singleOf(path);
    }

    return batchRouteAnswer(path, JSON.parse(body).external_ids);
  };

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const body = await bodyOf(req);
      const path = req.url ?? "";
      const [status, answer] = answerOf(req.method ?? "", path, body);

      requests.push(`${req.method} ${path.split("?")[0].split("/").at(-1)}`);
      batched.push(req.method === "POST" ? JSON.parse(body).external_ids : []);
      res.setHeader("content-type", "application/json");
      res.statusCode = status;
      res.end(JSON.stringify(answer));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const address = server.address();

    enforceTrue(
      address !== null && typeof address !== "string",
      Error,
      "no server address",
    );
    url = `http://127.0.0.1:${address.port}/`;
  });

  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  beforeEach(() => {
    requests.length = 0;
    batched.length = 0;
  });

  const graphAt = (
    kbId: string,
    ids: Record<string, string[]>,
    indexedCoverage?: CodeGraphReads["records"]["indexedCoverage"],
  ) => {
    const reads = utopiaReadsFrom(
      { UTOPIA_API_URL: url, UTOPIA_TOKEN: "utp_pat_1" },
      { retryDelayMs: 1 },
    );

    enforceTrue(reads, Error, "reads not configured");

    return new UtopiaCodeGraph(
      "o/r",
      { kbId, sourceId: "src-cov" },
      {
        records: {
          itemIds: async (_repo, key) => ids[key] ?? [],
          indexedCoverage,
        },
        ...scopeOf({
          reads,
          graph: {
            entitiesByName: async () => [],
            entitiesContaining: async () => [],
            entityDetail: async () => null,
          },
        }),
      },
    );
  };

  const counted = () => ({
    batches: requests.filter((r) => r === "POST by-external-ids").length,
    single: requests.filter((r) => r === "GET by-external-id").length,
  });

  it("reads the 1200 .lines items of src/big.test.ts in six batch requests and none one by one, and once for two asks", async () => {
    const graph = graphAt("kb-new", {
      "test:src/big.test.ts": linesIds("src/big.test.ts", 1200),
    });
    const first = await graph.testLines("src/big.test.ts");

    await graph.testLines("src/big.test.ts");
    expect({
      tests: first.length,
      last: first.at(-1),
      ...counted(),
    }).toEqual({
      tests: 1200,
      last: {
        test: "o/r:src/big.test.ts::test 1199",
        start: 1199,
        end: null,
        ranges: ["src/count.ts:1-2", "src/other.ts#run:3-4"],
      },
      batches: 6,
      single: 0,
    });
  });

  it("reads a .lines item Utopia lists as missing as no test", async () => {
    const graph = graphAt("kb-new", {
      "test:src/a.test.ts": [
        "test:src/a.test.ts#1.lines",
        "test:src/a.test.ts#gone.lines",
      ],
    });

    expect(
      (await graph.testLines("src/a.test.ts")).map(({ test }) => test),
    ).toEqual(["o/r:src/a.test.ts::test 1"]);
  });

  it("reads the items one by one when the batch route answers 405, asking it once for two test files", async () => {
    const graph = graphAt("kb-old", {
      "test:src/a.test.ts": linesIds("src/a.test.ts", 3),
      "test:src/b.test.ts": linesIds("src/b.test.ts", 2),
    });
    const tests = [
      ...(await graph.testLines("src/a.test.ts")),
      ...(await graph.testLines("src/b.test.ts")),
    ].map(({ test }) => test);

    expect({ tests, ...counted() }).toEqual({
      tests: [
        "o/r:src/a.test.ts::test 0",
        "o/r:src/a.test.ts::test 1",
        "o/r:src/a.test.ts::test 2",
        "o/r:src/b.test.ts::test 0",
        "o/r:src/b.test.ts::test 1",
      ],
      batches: 1,
      single: 5,
    });
  });

  it("reads the items one by one when the batch route answers 404, asking it once for two test files of the source", async () => {
    const graph = graphAt("kb-gone", {
      "test:src/a.test.ts": linesIds("src/a.test.ts", 3),
      "test:src/b.test.ts": linesIds("src/b.test.ts", 2),
    });
    const tests = [
      ...(await graph.testLines("src/a.test.ts")),
      ...(await graph.testLines("src/b.test.ts")),
    ];

    expect({ tests: tests.length, ...counted() }).toEqual({
      tests: 5,
      batches: 1,
      single: 5,
    });
  });

  it("reads all 201 items of src/big.test.ts one by one when Utopia answers the first batch of 200 and refuses the second with a 404", async () => {
    const graph = graphAt("kb-partial", {
      "test:src/big.test.ts": linesIds("src/big.test.ts", 201),
    });
    const tests = await graph.testLines("src/big.test.ts");

    expect({ tests: tests.length, ...counted() }).toEqual({
      tests: 201,
      batches: 2,
      single: 201,
    });
  });

  it("reads the .lines items of three test files in one batch request for a coverage read, keeping only the ranges of src/count.ts of the four candidate tests", async () => {
    const graph = graphAt("kb-new", {
      "test:src/a.test.ts": linesIds("src/a.test.ts", 2),
      "test:src/b.test.ts": linesIds("src/b.test.ts", 2),
      "test:src/c.test.ts": linesIds("src/c.test.ts", 2),
    });
    const lines = await graph.testRangesOf(
      ["src/a.test.ts", "src/b.test.ts", "src/c.test.ts"],
      "src/count.ts",
      new Set([
        "o/r:src/a.test.ts::test 0",
        "o/r:src/a.test.ts::test 1",
        "o/r:src/b.test.ts::test 1",
        "o/r:src/c.test.ts::test 0",
      ]),
    );

    expect({ lines, ...counted() }).toEqual({
      lines: [
        { test: "o/r:src/a.test.ts::test 0", ranges: ["src/count.ts:1-2"] },
        { test: "o/r:src/a.test.ts::test 1", ranges: ["src/count.ts:1-2"] },
        { test: "o/r:src/b.test.ts::test 1", ranges: ["src/count.ts:1-2"] },
        { test: "o/r:src/c.test.ts::test 0", ranges: ["src/count.ts:1-2"] },
      ],
      batches: 1,
      single: 0,
    });
  });

  it("uses indexed coverage for a complete test file and batches only an older test file", async () => {
    const graph = graphAt(
      "kb-new",
      {
        "test:src/a.test.ts": linesIds("src/a.test.ts", 1200),
        "test:src/b.test.ts": linesIds("src/b.test.ts", 1),
        "test:src/empty.test.ts": linesIds("src/empty.test.ts", 1),
      },
      async () =>
        new Map<string, CoverageFileEntry>([
          [
            "src/a.test.ts",
            {
              ranges: [
                {
                  test: "o/r:src/a.test.ts::test 0",
                  ranges: ["src/count.ts:9-10"],
                },
                {
                  test: "o/r:src/a.test.ts::test 1",
                  ranges: ["src/count.ts:11-12"],
                },
              ],
            },
          ],
          ["src/b.test.ts", { ids: linesIds("src/b.test.ts", 1) }],
          ["src/empty.test.ts", { ranges: [] }],
        ]),
    );
    const lines = await graph.testRangesOf(
      ["src/a.test.ts", "src/b.test.ts", "src/empty.test.ts"],
      "src/count.ts",
      new Set([
        "o/r:src/a.test.ts::test 0",
        "o/r:src/b.test.ts::test 0",
        "o/r:src/empty.test.ts::test 0",
      ]),
    );

    expect({ lines, batched }).toEqual({
      lines: [
        { test: "o/r:src/a.test.ts::test 0", ranges: ["src/count.ts:9-10"] },
        { test: "o/r:src/b.test.ts::test 0", ranges: ["src/count.ts:1-2"] },
      ],
      batched: [["test:src/b.test.ts#0.lines"]],
    });
  });

  it("takes the .lines items of src/a.test.ts its test lines read already holds for a coverage read, and batches only those of src/b.test.ts", async () => {
    const graph = graphAt("kb-new", {
      "test:src/a.test.ts": linesIds("src/a.test.ts", 2),
      "test:src/b.test.ts": linesIds("src/b.test.ts", 1),
    });

    await graph.testLines("src/a.test.ts");
    batched.length = 0;
    const lines = await graph.testRangesOf(
      ["src/a.test.ts", "src/b.test.ts"],
      "src/other.ts",
      new Set(["o/r:src/a.test.ts::test 1", "o/r:src/b.test.ts::test 0"]),
    );

    expect({ lines, batched }).toEqual({
      lines: [
        { test: "o/r:src/a.test.ts::test 1", ranges: ["src/other.ts#run:3-4"] },
        { test: "o/r:src/b.test.ts::test 0", ranges: ["src/other.ts#run:3-4"] },
      ],
      batched: [["test:src/b.test.ts#0.lines"]],
    });
  });

  it("answers a second coverage read of the same files with other candidate tests from that set, not from the first read's narrowed ranges", async () => {
    const graph = graphAt("kb-new", {
      "test:src/a.test.ts": linesIds("src/a.test.ts", 2),
    });
    const testsOf = async (candidate: string) =>
      (
        await graph.testRangesOf(
          ["src/a.test.ts"],
          "src/count.ts",
          new Set([candidate]),
        )
      ).map(({ test }) => test);

    expect({
      first: await testsOf("o/r:src/a.test.ts::test 0"),
      second: await testsOf("o/r:src/a.test.ts::test 1"),
    }).toEqual({
      first: ["o/r:src/a.test.ts::test 0"],
      second: ["o/r:src/a.test.ts::test 1"],
    });
  });
});
