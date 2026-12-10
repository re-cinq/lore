import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { enforceTrue } from "../../lib/enforce.js";
import { createGate, type Gate } from "../../lib/concurrency/gate.js";
import { UtopiaError } from "./utopia-client.js";
import { utopiaReadsFrom, type UtopiaReads } from "./utopia-reads.js";

interface Seen {
  method: string;
  url: string;
  authorization: string;
  body: string;
}

const fixture = (name: string) =>
  readFileSync(
    new URL(`../../domain/utopia/fixtures/${name}`, import.meta.url),
    "utf-8",
  );

const SLOW_MS = 300;

const LANE_MS = 100;

const delayOf = (url: string, body: string) => {
  const asked = url.endsWith("/by-external-ids")
    ? JSON.parse(body).external_ids.length
    : 0;
  const slow =
    url.startsWith("/api/v1/kbs/kb-stuck/") ||
    (url.startsWith("/api/v1/kbs/kb-slow/") && asked > 50);

  if (slow) {
    return SLOW_MS;
  }

  return /^\/api\/v1\/kbs\/kb-(lanes|first-only|second-422)\//.test(url)
    ? LANE_MS
    : 0;
};

const answerDelay = (url: string, body: string, status: number) => {
  if (status !== 422) {
    return delayOf(url, body);
  }

  return url.includes("/kb-404-then-422/") ? LANE_MS : 0;
};

const BIG =
  /^\/api\/v1\/kbs\/kb-big-(\d+)\/sources\/src-1\/documents\/by-external-ids$/;

const sizedAnswer = (url: string, body: string): [number, string] => {
  const budget = Number(BIG.exec(url)?.[1]);

  return JSON.parse(body).external_ids.length > budget
    ? [413, '{"error":"batch too large","code":"batch_too_large"}']
    : batchAnswer(body);
};

const BATCHED_SLOWLY =
  /^\/api\/v1\/kbs\/kb-(slow|stuck|lanes)\/sources\/src-1\/documents\/by-external-ids$/;

const batchAnswer = (body: string): [number, string] => {
  const ids = (JSON.parse(body).external_ids as string[]).map((id) =>
    id.trim(),
  );

  return [
    200,
    JSON.stringify({
      documents: ids
        .filter((id) => !id.startsWith("gone"))
        .map((id) => ({
          external_id: id,
          id: `doc-${id}`,
          sha256: "0".repeat(64),
          version: 1,
          updated_at: "2026-12-08T09:00:00Z",
          content: `content of ${id}`,
        })),
      missing: ids.filter((id) => id.startsWith("gone")),
    }),
  ];
};

let busyAnswers = 0;

let limitedAnswers = 0;

const BY_EXTERNAL_IDS =
  "/api/v1/kbs/kb-1/sources/src-1/documents/by-external-ids";

const BY_EXTERNAL_ID =
  "/api/v1/kbs/kb-1/sources/src-1/documents/by-external-id?external_id=";

const ROUTES: Record<string, (body: string) => [number, string]> = {
  [`POST ${BY_EXTERNAL_IDS}`]: batchAnswer,
  "POST /api/v1/kbs/kb-1/sources/src-gone/documents/by-external-ids": () => [
    404,
    '{"error":"source not found"}',
  ],
  "POST /api/v1/kbs/kb-405/sources/src-1/documents/by-external-ids": () => [
    405,
    "",
  ],
  "POST /api/v1/kbs/kb-busy/sources/src-1/documents/by-external-ids": (
    body,
  ) => {
    busyAnswers += 1;

    return busyAnswers === 1 ? [503, '{"error":"busy"}'] : batchAnswer(body);
  },
  "POST /api/v1/kbs/kb-limited/sources/src-1/documents/by-external-ids": (
    body,
  ) => {
    limitedAnswers += 1;

    return limitedAnswers === 1
      ? [429, '{"error":"too many requests"}']
      : batchAnswer(body);
  },
  "POST /api/v1/kbs/kb-partial/sources/src-1/documents/by-external-ids": (
    body,
  ) =>
    JSON.parse(body).external_ids.length === 200
      ? batchAnswer(body)
      : [404, '{"error":"source not found"}'],
  "POST /api/v1/kbs/kb-first-only/sources/src-1/documents/by-external-ids": (
    body,
  ) =>
    seen.length === 1
      ? batchAnswer(body)
      : [404, '{"error":"source not found"}'],
  "POST /api/v1/kbs/kb-second-422/sources/src-1/documents/by-external-ids": (
    body,
  ) =>
    seen.length === 2
      ? [422, '{"error":"at most 500 external_ids"}']
      : batchAnswer(body),
  "POST /api/v1/kbs/kb-404-then-405/sources/src-1/documents/by-external-ids": (
    body,
  ) => {
    if (seen.length === 1) {
      return batchAnswer(body);
    }

    return seen.length === 2 ? [404, '{"error":"Not found"}'] : [405, ""];
  },
  "POST /api/v1/kbs/kb-404-then-422/sources/src-1/documents/by-external-ids": (
    body,
  ) => {
    if (seen.length === 1) {
      return batchAnswer(body);
    }

    return seen.length === 2
      ? [404, '{"error":"Not found"}']
      : [422, '{"error":"at most 500 external_ids"}'];
  },
  "POST /api/v1/kbs/kb-shapeless/sources/src-1/documents/by-external-ids":
    () => [200, '{"documents":[]}'],
  "POST /api/v1/kbs/kb-422/sources/src-1/documents/by-external-ids": () => [
    422,
    '{"error":"at most 500 external_ids"}',
  ],
  "POST /api/v1/kbs/kb-1/search": (body) =>
    JSON.parse(body).offset + JSON.parse(body).top_k > 100
      ? [
          422,
          '{"error":"offset + top_k may not exceed 100","code":"page_too_deep"}',
        ]
      : [200, fixture("search-page.json")],
  [`GET ${BY_EXTERNAL_ID}stmt%3Aspecs%2Futopia-graph-mirror%2Fspec.md%230003`]:
    () => [200, fixture("stored-document.json")],
};

const answerOf = (asked: string, body: string): [number, string] => {
  if (BIG.test(asked.split(" ")[1])) {
    return sizedAnswer(asked.split(" ")[1], body);
  }
  const route = BATCHED_SLOWLY.test(asked.split(" ")[1])
    ? batchAnswer
    : ROUTES[asked];

  return route ? route(body) : [404, '{"error":"Not found"}'];
};

const seen: Seen[] = [];
let server: Server;
let reads: UtopiaReads;
let readsAt: (requestTimeoutMs?: number) => UtopiaReads;

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = "";

    req.on("data", (chunk) => (body += String(chunk)));
    req.on("end", () => resolve(body));
  });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await readBody(req);

    seen.push({
      method: req.method ?? "",
      url: req.url ?? "",
      authorization: String(req.headers.authorization ?? ""),
      body,
    });
    const url = req.url ?? "";
    const [status, payload] = answerOf(`${req.method} ${url}`, body);

    await new Promise((resolve) =>
      setTimeout(resolve, answerDelay(url, body, status)),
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
  readsAt = (requestTimeoutMs) => {
    const configured = utopiaReadsFrom(
      {
        UTOPIA_API_URL: `http://127.0.0.1:${addr.port}/`,
        UTOPIA_TOKEN: "utp_pat_1",
      },
      { retryDelayMs: 1, requestTimeoutMs },
    );

    enforceTrue(configured, Error, "reads not configured");

    return configured;
  };
  reads = readsAt();
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  seen.length = 0;
});

describe("utopiaReadsFrom", () => {
  it("returns null when the URL or the token is unset", () => {
    expect([
      utopiaReadsFrom({ UTOPIA_TOKEN: "utp_pat_1" }),
      utopiaReadsFrom({ UTOPIA_API_URL: "http://utopia" }),
    ]).toEqual([null, null]);
  });
});

describe("search", () => {
  it("posts q, top_k 50 and offset 0 to /api/v1/kbs/kb-1/search with the PAT", async () => {
    const page = await reads.search("kb-1", "retry a 422", {
      topK: 50,
      offset: 0,
    });

    expect({
      seen,
      externalIds: page.hits.map((hit) => hit.externalId),
    }).toEqual({
      seen: [
        {
          method: "POST",
          url: "/api/v1/kbs/kb-1/search",
          authorization: "Bearer utp_pat_1",
          body: '{"q":"retry a 422","top_k":50,"offset":0}',
        },
      ],
      externalIds: ["stmt:specs/utopia-graph-mirror/spec.md#0003.2", null],
    });
  });

  it("throws on a 422 page_too_deep without retrying", async () => {
    const failure = await reads
      .search("kb-1", "retry", { topK: 50, offset: 60 })
      .catch((error: unknown) => error);

    expect({
      instance: failure instanceof UtopiaError,
      status: (failure as UtopiaError).status,
      requests: seen.length,
    }).toEqual({ instance: true, status: 422, requests: 1 });
  });
});

describe("documentByExternalId", () => {
  it("returns the stored stmt:specs/utopia-graph-mirror/spec.md#0003 at version 2, its id encoded into the query", async () => {
    const document = await reads.documentByExternalId(
      "kb-1",
      "src-1",
      "stmt:specs/utopia-graph-mirror/spec.md#0003",
    );

    expect({ id: document?.externalId, version: document?.version }).toEqual({
      id: "stmt:specs/utopia-graph-mirror/spec.md#0003",
      version: 2,
    });
  });

  it("returns null on a 404 from by-external-id", async () => {
    expect(
      await reads.documentByExternalId("kb-1", "src-1", "stmt:gone.md#0001"),
    ).toBe(null);
  });
});

describe("documentsByExternalIds", () => {
  const idsOf = (count: number) =>
    Array.from({ length: count }, (_, n) => `test:src/a.test.ts#${n}.lines`);

  it("asks for 401 ids in three requests of 200, 200 and 1 to by-external-ids and hands each content to the reader", async () => {
    const found = await reads.documentsByExternalIds(
      "kb-1",
      "src-1",
      idsOf(401),
      (content) => content.length,
    );

    expect({
      requests: seen.map(({ method, url, body }) => [
        method,
        url,
        JSON.parse(body).external_ids.length,
      ]),
      found: found?.size,
      first: found?.get("test:src/a.test.ts#0.lines"),
    }).toEqual({
      requests: [
        ["POST", BY_EXTERNAL_IDS, 200],
        ["POST", BY_EXTERNAL_IDS, 200],
        ["POST", BY_EXTERNAL_IDS, 1],
      ],
      found: 401,
      first: "content of test:src/a.test.ts#0.lines".length,
    });
  });

  const counting = (gate: Gate) => {
    const sent: { alongside: number; answeredBefore: number }[] = [];
    const flight = { open: 0, answered: 0 };
    const through: Gate = (task) =>
      gate(async () => {
        flight.open += 1;
        sent.push({ alongside: flight.open, answeredBefore: flight.answered });

        try {
          return await task();
        } finally {
          flight.open -= 1;
          flight.answered += 1;
        }
      });

    return { sent, through };
  };

  it("sends the first request of 2,000 ids alone and the nine others at most 8 at once, and reads all 2,000", async () => {
    const { sent, through } = counting((task) => task());
    const found = await reads.documentsByExternalIdsThrough?.(through)(
      "kb-lanes",
      "src-1",
      idsOf(2000),
      (content) => content,
    );

    expect({
      requests: seen.length,
      answeredBeforeTheSecond: sent[1].answeredBefore,
      mostAtOnce: Math.max(...sent.map(({ alongside }) => alongside)),
      found: found?.size,
    }).toEqual({
      requests: 10,
      answeredBeforeTheSecond: 1,
      mostAtOnce: 8,
      found: 2000,
    });
  });

  it("sends each of the 10 requests of 2,000 ids through the gate it is given, 2 at once through a gate of 2", async () => {
    const { sent, through } = counting(createGate(2));

    await reads.documentsByExternalIdsThrough?.(through)(
      "kb-lanes",
      "src-1",
      idsOf(2000),
      (content) => content,
    );

    expect({
      passed: sent.length,
      mostAtOnce: Math.max(...sent.map(({ alongside }) => alongside)),
    }).toEqual({ passed: 10, mostAtOnce: 2 });
  });

  it("answers null for 4,000 ids and sends 9 of their 20 requests when Utopia answers the first and refuses the next 8 with a 404", async () => {
    const found = await reads.documentsByExternalIds(
      "kb-first-only",
      "src-1",
      idsOf(4000),
      (content) => content,
    );

    expect({ found, requests: seen.length }).toEqual({
      found: null,
      requests: 9,
    });
  });

  it("throws the 422 Utopia answers the second of the 20 requests of 4,000 ids with at once, and sends no request after the 9 then in flight", async () => {
    const failure = await reads
      .documentsByExternalIds(
        "kb-second-422",
        "src-1",
        idsOf(4000),
        (content) => content,
      )
      .catch((thrown: unknown) => thrown);

    await new Promise((resolve) => setTimeout(resolve, 5 * LANE_MS));

    expect({
      status: failure instanceof UtopiaError && failure.status,
      requests: seen.length,
    }).toEqual({ status: 422, requests: 9 });
  });

  it("sends 2 of the 20 requests of 4,000 ids through a gate of 1 when Utopia answers the second with a 422, none of the 7 that waited at the gate", async () => {
    const failure = await reads
      .documentsByExternalIdsThrough?.(createGate(1))(
        "kb-second-422",
        "src-1",
        idsOf(4000),
        (content) => content,
      )
      .catch((thrown: unknown) => thrown);

    await new Promise((resolve) => setTimeout(resolve, 2 * LANE_MS));

    expect({
      status: failure instanceof UtopiaError && failure.status,
      requests: seen.length,
    }).toEqual({ status: 422, requests: 2 });
  });

  it("sends one request for 10 reads of src-gone at once through a gate of 1, the 9 that waited at the gate finding the 404 remembered", async () => {
    const batch = readsAt().documentsByExternalIdsThrough?.(createGate(1));
    const found = await Promise.all(
      Array.from({ length: 10 }, () =>
        batch?.("kb-1", "src-gone", idsOf(3), (content) => content),
      ),
    );

    expect({ found: new Set(found), requests: seen.length }).toEqual({
      found: new Set([null]),
      requests: 1,
    });
  });

  it("answers null for 4,000 ids when Utopia answers the second request 404 and then the 7 in flight with a 422", async () => {
    const found = await reads
      .documentsByExternalIds(
        "kb-404-then-422",
        "src-1",
        idsOf(4000),
        (content) => content,
      )
      .catch((thrown: unknown) => thrown);

    expect(found).toBeNull();
  });

  it("asks the batch route for no other source after a read whose second request Utopia answers 404 and whose third 405", async () => {
    const fresh = readsAt();
    const found = await fresh.documentsByExternalIds(
      "kb-404-then-405",
      "src-1",
      idsOf(4000),
      (content) => content,
    );
    const during = seen.length;
    const other = await fresh.documentsByExternalIds(
      "kb-1",
      "src-1",
      idsOf(3),
      (content) => content,
    );

    expect({ found, other, after: seen.length - during }).toEqual({
      found: null,
      other: null,
      after: 0,
    });
  });

  it("answers null for 201 ids when Utopia answers the first batch of 200 and refuses the second with a 404", async () => {
    const found = await reads.documentsByExternalIds(
      "kb-partial",
      "src-1",
      idsOf(201),
      (content) => content,
    );

    expect({
      found,
      sizes: seen.map(({ body }) => JSON.parse(body).external_ids.length),
    }).toEqual({ found: null, sizes: [200, 1] });
  });

  it("leaves out gone:1, which Utopia lists as missing, and asks for a repeated id once", async () => {
    const found = await reads.documentsByExternalIds(
      "kb-1",
      "src-1",
      ["code:src/a.ts", "gone:1", "code:src/a.ts"],
      (content) => content,
    );

    expect({
      found: found && [...found],
      asked: seen.map(({ body }) => JSON.parse(body).external_ids),
    }).toEqual({
      found: [["code:src/a.ts", "content of code:src/a.ts"]],
      asked: [["code:src/a.ts", "gone:1"]],
    });
  });

  it("keys the document Utopia answers under the trimmed id by each asked id it trims to, the one with a trailing space too", async () => {
    const found = await reads.documentsByExternalIds(
      "kb-1",
      "src-1",
      ["code:src/a.ts ", "code:src/a.ts"],
      (content) => content,
    );

    expect(found && [...found]).toEqual([
      ["code:src/a.ts ", "content of code:src/a.ts"],
      ["code:src/a.ts", "content of code:src/a.ts"],
    ]);
  });

  it("answers null for kb-old, whose old router answers the unknown batch route with a 404 and a Not found error body, and asks it no more for that source on the same reads", async () => {
    const old = readsAt();
    const first = await old.documentsByExternalIds(
      "kb-old",
      "src-1",
      ["code:src/a.ts"],
      (content) => content,
    );
    const second = await old.documentsByExternalIds(
      "kb-old",
      "src-1",
      ["code:src/b.ts"],
      (content) => content,
    );

    expect({ first, second, requests: seen.length }).toEqual({
      first: null,
      second: null,
      requests: 1,
    });
  });

  it("answers null for src-gone, whose batch the route refuses with a 404, still sends the batch of src-1 on the same reads, and asks for src-gone no more", async () => {
    const same = readsAt();
    const ask = (sourceId: string) =>
      same.documentsByExternalIds(
        "kb-1",
        sourceId,
        ["code:src/a.ts"],
        (content) => content,
      );
    const refused = await ask("src-gone");
    const found = await ask("src-1");

    await ask("src-gone");

    expect({
      refused,
      found: found && [...found.keys()],
      requests: seen.map(({ url }) => url),
    }).toEqual({
      refused: null,
      found: ["code:src/a.ts"],
      requests: [
        "/api/v1/kbs/kb-1/sources/src-gone/documents/by-external-ids",
        BY_EXTERNAL_IDS,
      ],
    });
  });

  it("asks a chunk of 200 that times out again as halves of 100 and then 50, the rest of the read at 50, and reads all 300", async () => {
    const found = await readsAt(100).documentsByExternalIds(
      "kb-slow",
      "src-1",
      idsOf(300),
      (content) => content,
    );

    expect({
      sizes: seen.map(({ body }) => JSON.parse(body).external_ids.length),
      found: found?.size,
    }).toEqual({ sizes: [200, 100, 50, 50, 50, 50, 50, 50], found: 300 });
  });

  it("splits 250 ids Utopia refuses as too large above 60 into halves until 50 fit, and asks the rest of the read at 50", async () => {
    const found = await reads.documentsByExternalIds(
      "kb-big-60",
      "src-1",
      idsOf(250),
      (content) => content,
    );

    expect({
      sizes: seen.map(({ body }) => JSON.parse(body).external_ids.length),
      found: found?.size,
    }).toEqual({ sizes: [200, 100, 50, 50, 50, 50, 50], found: 250 });
  });

  it("splits a too-large batch of 10 down to the 3 Utopia takes, below the floor of 25", async () => {
    const found = await reads.documentsByExternalIds(
      "kb-big-3",
      "src-1",
      idsOf(10),
      (content) => content,
    );

    expect({
      sizes: seen.map(({ body }) => JSON.parse(body).external_ids.length),
      found: found?.size,
    }).toEqual({ sizes: [10, 5, 3, 2, 3, 2], found: 10 });
  });

  it("throws the 413 of a single id", async () => {
    const failure = await reads
      .documentsByExternalIds("kb-big-0", "src-1", idsOf(2), (c) => c)
      .catch((error: unknown) => error);

    expect({
      status: (failure as UtopiaError).status,
      sizes: seen.map(({ body }) => JSON.parse(body).external_ids.length),
    }).toEqual({ status: 413, sizes: [2, 1] });
  });

  it("hands the 3 documents of the first half to the reader before it asks for the second half", async () => {
    const readAfter: number[] = [];

    await reads.documentsByExternalIds("kb-big-3", "src-1", idsOf(6), () =>
      readAfter.push(seen.length),
    );

    expect(readAfter).toEqual([2, 2, 2, 3, 3, 3]);
  });

  it("halves 40 ids that time out and throws the timeout of the first half of 20, at most the floor of 25", async () => {
    const failure = await readsAt(100)
      .documentsByExternalIds("kb-stuck", "src-1", idsOf(40), (c) => c)
      .catch((error: unknown) => error);

    expect({
      name: (failure as Error).name,
      sizes: seen.map(({ body }) => JSON.parse(body).external_ids.length),
    }).toEqual({ name: "TimeoutError", sizes: [40, 20] });
  });

  it("throws the timeout of a chunk of 25, the floor, after splitting one of 50", async () => {
    const failure = await readsAt(100)
      .documentsByExternalIds("kb-stuck", "src-1", idsOf(50), (c) => c)
      .catch((error: unknown) => error);

    expect({
      name: (failure as Error).name,
      sizes: seen.map(({ body }) => JSON.parse(body).external_ids.length),
    }).toEqual({ name: "TimeoutError", sizes: [50, 25] });
  });

  it("answers null for a Utopia whose batch route answers 405, without retrying it, and asks it no more for any source on the same reads", async () => {
    const same = readsAt();
    const found = await same.documentsByExternalIds(
      "kb-405",
      "src-1",
      ["code:src/a.ts"],
      (content) => content,
    );
    const other = await same.documentsByExternalIds(
      "kb-1",
      "src-1",
      ["code:src/a.ts"],
      (content) => content,
    );

    expect({ found, other, requests: seen.length }).toEqual({
      found: null,
      other: null,
      requests: 1,
    });
  });

  it("asks again once after a 503 from the batch route and reads the documents of the second answer", async () => {
    busyAnswers = 0;
    const found = await reads.documentsByExternalIds(
      "kb-busy",
      "src-1",
      ["code:src/a.ts"],
      (content) => content,
    );

    expect({
      found: found && [...found.keys()],
      requests: seen.length,
    }).toEqual({ found: ["code:src/a.ts"], requests: 2 });
  });

  it("asks again once after a 429 from the batch route and reads the documents of the second answer", async () => {
    limitedAnswers = 0;
    const found = await reads.documentsByExternalIds(
      "kb-limited",
      "src-1",
      ["code:src/a.ts"],
      (content) => content,
    );

    expect({
      found: found && [...found.keys()],
      requests: seen.length,
    }).toEqual({ found: ["code:src/a.ts"], requests: 2 });
  });

  it("throws a 200 answer of the batch route without missing rather than reading it as no route, and asks the route again on the next read", async () => {
    const same = readsAt();
    const ask = () =>
      same
        .documentsByExternalIds("kb-shapeless", "src-1", ["a"], (c) => c)
        .then(
          () => "answered",
          (error: unknown) => (error as Error).name,
        );
    const outcomes = [await ask(), await ask()];

    expect({ outcomes, requests: seen.length }).toEqual({
      outcomes: ["ZodError", "ZodError"],
      requests: 2,
    });
  });

  it("throws a 422 from the batch route as a UtopiaError rather than reading it as no route, and asks the route again on the next read", async () => {
    const strict = readsAt();
    const ask = () =>
      strict
        .documentsByExternalIds("kb-422", "src-1", ["a"], (content) => content)
        .catch((error: unknown) => error);
    const failures = [await ask(), await ask()];

    expect({
      statuses: failures.map((failure) => (failure as UtopiaError).status),
      requests: seen.length,
    }).toEqual({ statuses: [422, 422], requests: 2 });
  });
});
