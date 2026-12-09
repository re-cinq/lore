import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { enforceTrue } from "../../lib/enforce.js";
import { UtopiaError } from "./utopia-client.js";
import {
  utopiaGraphReadsFrom,
  type UtopiaGraphReads,
} from "./utopia-graph-reads.js";

const fixture = (name: string) =>
  readFileSync(
    new URL(`../../domain/utopia/fixtures/${name}`, import.meta.url),
    "utf-8",
  );

const STATEMENT = "7a3e0000-0000-4000-8000-000000000064";

const STATEMENT_TYPE = "7a3e0000-0000-4000-8000-000000000001";

const KB = "/api/v1/kbs/kb-1";

const INSTANCES = `${KB}/ontology/entity-types/${STATEMENT_TYPE}/entities`;

const MISSING = "missing_predicate=validated_by&missing_direction=out";

const ROUTES: Record<string, () => [number, string]> = {
  [`${KB}/ontology`]: () => [200, fixture("ontology.json")],
  [`${KB}/entities?q=re-cinq%2Flore%3Aspecs%2Futopia-graph-mirror%2Fspec.md%23s0003&exact=true&limit=100&offset=0`]:
    () => [200, fixture("entities-by-name.json")],
  [`${KB}/entities?q=%23s0003&limit=100&offset=0`]: () => [
    200,
    fixture("entities-by-name.json"),
  ],
  [`${KB}/entities/${STATEMENT}`]: () => [200, fixture("entity-detail.json")],
  [`${INSTANCES}?page=0&per=100&${MISSING}`]: () => [
    200,
    fixture("instances-statement-missing-validated-by-page-0.json"),
  ],
  [`${INSTANCES}?page=1&per=100&${MISSING}`]: () => [
    200,
    fixture("instances-statement-missing-validated-by-page-1.json"),
  ],
  [`${INSTANCES}?page=0&per=100`]: () => [200, '{"entities":[],"total":0}'],
  [`${KB}/graph/neighborhood?entity=${STATEMENT}&hops=2`]: () => [
    200,
    fixture("neighbourhood.json"),
  ],
};

const NEIGHBOURS = /^\/api\/v1\/kbs\/([^/]+)\/entities\/neighbours$/;

const COVERED_BY: Record<string, [string, string | null][]> = {
  "file-1": [
    ["test-1", "o/r:src/a.test.ts::adds"],
    ["test-2", null],
  ],
  "def-1": [["test-1", "o/r:src/a.test.ts::adds"]],
};

const REFUSALS: Record<string, [number, string]> = {
  "kb-none": [404, '{"error":"Not found"}'],
  "kb-old": [405, '{"error":"Method not allowed"}'],
  "kb-denied": [403, '{"error":"Forbidden"}'],
  "kb-odd": [200, '{"entities":[]}'],
};

const BUSY_ONCE: Record<string, [number, string]> = {
  "kb-busy": [503, '{"error":"busy"}'],
  "kb-limited": [429, '{"error":"Too many requests"}'],
};

const BUSY_STATUSES = Object.entries(BUSY_ONCE).map(
  ([kb, [status]]) => [kb, status] as const,
);

interface NeighboursAsk {
  entity_ids: string[];
  predicate: string;
  direction: string;
}

const neighbourRows = ({ entity_ids, predicate, direction }: NeighboursAsk) =>
  entity_ids.flatMap((asked) =>
    (predicate === "covers" && direction === "in"
      ? (COVERED_BY[asked] ?? [])
      : []
    ).map(([id, name]) => ({ entity_id: asked, id, name })),
  );

const bodyOf = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = "";

    req.on("data", (chunk) => (body += String(chunk)));
    req.on("end", () => resolve(body));
  });

const seen: string[] = [];
const posted: number[] = [];
const busyOnce = new Set<string>();
let server: Server;
let reads: UtopiaGraphReads;
let baseUrl: string;

function answer(req: IncomingMessage, body: string): [number, string] {
  const url = req.url ?? "";
  const kb = NEIGHBOURS.exec(url)?.[1];

  if (req.headers.authorization !== "Bearer utp_pat_1") {
    return [401, '{"error":"Unauthorized"}'];
  }

  return req.method === "POST" && kb
    ? neighboursAnswer(kb, body)
    : readAnswer(url);
}

function neighboursAnswer(kb: string, body: string): [number, string] {
  const ask = JSON.parse(body) as NeighboursAsk;

  posted.push(ask.entity_ids.length);

  if (kb in REFUSALS) {
    return REFUSALS[kb];
  }

  if (kb in BUSY_ONCE && !busyOnce.has(`neighbours ${kb}`)) {
    busyOnce.add(`neighbours ${kb}`);

    return BUSY_ONCE[kb];
  }

  return ask.entity_ids.length > 200
    ? [400, '{"error":"too_many_entity_ids"}']
    : [200, JSON.stringify({ neighbours: neighbourRows(ask) })];
}

function readAnswer(url: string): [number, string] {
  if (url.startsWith("/api/v1/kbs/kb-busy/") && !busyOnce.has(url)) {
    busyOnce.add(url);

    return [503, '{"error":"busy"}'];
  }
  const route = ROUTES[url.replace("/kbs/kb-busy/", "/kbs/kb-1/")];

  return route ? route() : [404, '{"error":"Not found"}'];
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const [status, payload] = answer(req, await bodyOf(req));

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
  baseUrl = `http://127.0.0.1:${addr.port}`;
  const configured = utopiaGraphReadsFrom(
    { UTOPIA_API_URL: baseUrl, UTOPIA_TOKEN: "utp_pat_1" },
    { retryDelayMs: 1 },
  );

  enforceTrue(configured, Error, "graph reads not configured");
  reads = configured;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  seen.length = 0;
  posted.length = 0;
});

const freshReads = () => {
  const fresh = utopiaGraphReadsFrom(
    { UTOPIA_API_URL: baseUrl, UTOPIA_TOKEN: "utp_pat_1" },
    { retryDelayMs: 1 },
  );

  enforceTrue(fresh, Error, "graph reads not configured");

  return fresh;
};

describe("utopiaGraphReadsFrom", () => {
  it("returns null when the URL or the token is unset", () => {
    expect([
      utopiaGraphReadsFrom({ UTOPIA_TOKEN: "utp_pat_1" }),
      utopiaGraphReadsFrom({ UTOPIA_API_URL: "http://utopia" }),
    ]).toEqual([null, null]);
  });
});

describe("ontology", () => {
  it("reads GET /kbs/kb-1/ontology once for two reads of one base", async () => {
    const first = await reads.ontology("kb-1");
    const second = await reads.ontology("kb-1");

    expect({
      same: first === second,
      types: second.entityTypes.length,
      requests: seen,
    }).toEqual({
      same: true,
      types: 5,
      requests: ["GET /api/v1/kbs/kb-1/ontology"],
    });
  });

  it("retries a 503 from the ontology read once and then answers", async () => {
    const ontology = await reads.ontology("kb-busy");

    expect({
      relations: ontology.relationTypes.length,
      requests: seen.length,
    }).toEqual({
      relations: 3,
      requests: 2,
    });
  });
});

describe("entitiesByName", () => {
  it("asks for the exact name re-cinq/lore:specs/utopia-graph-mirror/spec.md#s0003 and returns its one statement", async () => {
    const found = await reads.entitiesByName(
      "kb-1",
      "re-cinq/lore:specs/utopia-graph-mirror/spec.md#s0003",
    );

    expect(found.map((entity) => [entity.id, entity.typeKey])).toEqual([
      [STATEMENT, "statement"],
    ]);
  });
});

describe("entitiesContaining", () => {
  it("asks for #s0003 without exact=true and returns the statement whose canonical name contains it", async () => {
    const found = await reads.entitiesContaining("kb-1", "#s0003");

    expect(found.map((entity) => [entity.id, entity.typeKey])).toEqual([
      [STATEMENT, "statement"],
    ]);
  });
});

describe("entityDetail", () => {
  it("returns the statement's four facts with its validated_by test", async () => {
    const detail = await reads.entityDetail("kb-1", STATEMENT);

    expect(
      detail?.facts
        .filter((fact) => fact.predicate === "validated_by")
        .map((fact) => fact.otherType),
    ).toEqual(["Test"]);
  });

  it("returns null on a 404 from the entity detail", async () => {
    expect(
      await reads.entityDetail("kb-1", "7a3e0000-0000-4000-8000-0000000003e7"),
    ).toBe(null);
  });

  it("throws a UtopiaError on a 401 from the entity detail", async () => {
    const failure = await utopiaGraphReadsFrom(
      { UTOPIA_API_URL: baseUrl, UTOPIA_TOKEN: "utp_push_key" },
      { retryDelayMs: 1 },
    )
      ?.entityDetail("kb-1", STATEMENT)
      .catch((error: unknown) => error);

    expect((failure as UtopiaError).status).toBe(401);
  });
});

describe("neighbours", () => {
  const COVERS = ["covers", "in"] as const;

  it("asks POST /kbs/kb-1/entities/neighbours once for who covers file-1, def-1 and def-2, and lists def-2, which nothing covers, with none", async () => {
    const found = await freshReads().neighbours(
      "kb-1",
      ["file-1", "def-1", "def-2", "file-1"],
      ...COVERS,
    );

    expect({ found: [...(found ?? [])], requests: seen, posted }).toEqual({
      found: [
        [
          "file-1",
          [
            { id: "test-1", name: "o/r:src/a.test.ts::adds" },
            { id: "test-2", name: "" },
          ],
        ],
        ["def-1", [{ id: "test-1", name: "o/r:src/a.test.ts::adds" }]],
        ["def-2", []],
      ],
      requests: ["POST /api/v1/kbs/kb-1/entities/neighbours"],
      posted: [3],
    });
  });

  it("lists no neighbour of file-1 over defines out, a predicate and direction the base holds no fact of", async () => {
    const found = await freshReads().neighbours(
      "kb-1",
      ["file-1"],
      "defines",
      "out",
    );

    expect([...(found ?? [])]).toEqual([["file-1", []]]);
  });

  it("asks for 450 entities in requests of 200, 200 and 50 ids, and for no entity in none", async () => {
    const ids = Array.from({ length: 449 }, (_, n) => `def-${n + 10}`);
    const fresh = freshReads();
    const none = await fresh.neighbours("kb-1", [], ...COVERS);
    const found = await fresh.neighbours("kb-1", ["file-1", ...ids], ...COVERS);

    expect({
      none: none?.size,
      entities: found?.size,
      first: found?.get("file-1")?.length,
      posted,
    }).toEqual({ none: 0, entities: 450, first: 2, posted: [200, 200, 50] });
  });

  it("answers null on a 405 from the route, and asks it no more, for that base or another", async () => {
    const fresh = freshReads();
    const answers = [
      await fresh.neighbours("kb-old", ["file-1"], ...COVERS),
      await fresh.neighbours("kb-old", ["def-1"], ...COVERS),
      await fresh.neighbours("kb-1", ["file-1"], ...COVERS),
    ];

    expect({ answers, requests: seen }).toEqual({
      answers: [null, null, null],
      requests: ["POST /api/v1/kbs/kb-old/entities/neighbours"],
    });
  });

  it("answers null on a 404 from the route for kb-none, asks it no more for that base, and still asks it for kb-1", async () => {
    const fresh = freshReads();
    const refused = [
      await fresh.neighbours("kb-none", ["file-1"], ...COVERS),
      await fresh.neighbours("kb-none", ["def-1"], ...COVERS),
    ];
    const served = await fresh.neighbours("kb-1", ["def-1"], ...COVERS);

    expect({ refused, served: served?.get("def-1"), requests: seen }).toEqual({
      refused: [null, null],
      served: [{ id: "test-1", name: "o/r:src/a.test.ts::adds" }],
      requests: [
        "POST /api/v1/kbs/kb-none/entities/neighbours",
        "POST /api/v1/kbs/kb-1/entities/neighbours",
      ],
    });
  });

  it.each(BUSY_STATUSES)(
    "asks the route of %s again after its %s and answers who covers def-1 from the second request",
    async (kb) => {
      const found = await freshReads().neighbours(kb, ["def-1"], ...COVERS);

      expect({ found: found?.get("def-1"), requests: seen }).toEqual({
        found: [{ id: "test-1", name: "o/r:src/a.test.ts::adds" }],
        requests: Array.from(
          { length: 2 },
          () => `POST /api/v1/kbs/${kb}/entities/neighbours`,
        ),
      });
    },
  );

  it.each(["kb-none", "kb-old"])(
    "asks the route of %s, which answers a 404 or a 405, once and not again as it would after a 503",
    async (kb) => {
      const found = await freshReads().neighbours(kb, ["def-1"], ...COVERS);

      expect({ found, requests: seen }).toEqual({
        found: null,
        requests: [`POST /api/v1/kbs/${kb}/entities/neighbours`],
      });
    },
  );

  it("throws the UtopiaError of a 403 from the route, and asks it again on the next read", async () => {
    const fresh = freshReads();
    const failure = await fresh
      .neighbours("kb-denied", ["file-1"], ...COVERS)
      .catch((error: unknown) => error);
    const next = await fresh.neighbours("kb-1", ["def-1"], ...COVERS);

    expect({
      status: (failure as UtopiaError).status,
      next: next?.get("def-1")?.length,
      requests: seen.length,
    }).toEqual({ status: 403, next: 1, requests: 2 });
  });

  it("throws on an answer that lists no neighbours, and does not take it for a missing route", async () => {
    const fresh = freshReads();
    const failure = await fresh
      .neighbours("kb-odd", ["file-1"], ...COVERS)
      .catch((error: unknown) => error);
    const next = await fresh.neighbours("kb-1", ["def-1"], ...COVERS);

    expect({
      threw: failure instanceof Error,
      next: next?.get("def-1")?.length,
    }).toEqual({ threw: true, next: 1 });
  });
});

describe("instancesOf", () => {
  it("pages the statements lacking validated_by across the 100-instance page boundary to all 103", async () => {
    const list = await reads.instancesOf("kb-1", STATEMENT_TYPE, {
      predicate: "validated_by",
    });

    expect({
      count: list.entities.length,
      last: list.entities.at(-1)?.name,
      requests: seen.length,
    }).toEqual({
      count: 103,
      last: "re-cinq/lore:specs/a-102/spec.md#s0001",
      requests: 2,
    });
  });

  it("lists the type without missing_predicate when no relation is asked", async () => {
    const list = await reads.instancesOf("kb-1", STATEMENT_TYPE);

    expect({ list, requests: seen }).toEqual({
      list: { entities: [], total: 0, missing: null },
      requests: [`GET ${INSTANCES}?page=0&per=100`],
    });
  });
});

describe("neighbourhood", () => {
  it("reads two hops around the statement: its section, itself and its test", async () => {
    const around = await reads.neighbourhood("kb-1", STATEMENT);

    expect(around.nodes.map((node) => node.typeKey)).toEqual([
      "statement",
      "section",
      "test",
    ]);
  });
});
