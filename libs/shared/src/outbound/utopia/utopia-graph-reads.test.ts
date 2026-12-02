import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createServer, type Server } from "node:http";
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

const seen: string[] = [];
const busyOnce = new Set<string>();
let server: Server;
let reads: UtopiaGraphReads;
let baseUrl: string;

function answer(url: string, authorization: string): [number, string] {
  if (authorization !== "Bearer utp_pat_1") {
    return [401, '{"error":"Unauthorized"}'];
  }

  if (url.startsWith("/api/v1/kbs/kb-busy/") && !busyOnce.has(url)) {
    busyOnce.add(url);

    return [503, '{"error":"busy"}'];
  }
  const route = ROUTES[url.replace("/kbs/kb-busy/", "/kbs/kb-1/")];

  return route ? route() : [404, '{"error":"Not found"}'];
}

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const [status, payload] = answer(
      req.url ?? "",
      String(req.headers.authorization ?? ""),
    );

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
});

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
