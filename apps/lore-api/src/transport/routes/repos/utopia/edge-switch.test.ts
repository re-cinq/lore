import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

vi.mock("../../../../outbound/project-boot.js", () => ({
  projectFor: async () => ({
    repo: {},
    settings: { rawSettings: async () => repoSettings },
  }),
}));

import { buildServer } from "../../../../app/build-server.js";
import { openApiArtifactPath } from "../../../openapi/gen-openapi.js";
import {
  makePool,
  type MockPool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const SETTINGS = { utopia: { kb_id: "kb-1" } };
const STAMP = "2026-12-14T10:00:00.000000Z";
const QUIET = "2026-12-14T10:00:05.000000Z";
const B1 = {
  id: "b-1",
  phrase: "covers",
  direction: "reverse",
  marks: null,
  property: "covers",
};
const originalEnv = { ...process.env };
const utopiaCalls: string[] = [];
let repoSettings: Record<string, unknown> = SETTINGS;
let server: Server;
let utopia = {
  bound: [B1],
  refuseBinding: false,
  b1BoundTo: null as string | null,
};
let held = heldBy({});
let lateRead: string | null = null;

const progressOf = (unbound: Record<string, unknown[]>) => [
  JSON.stringify({
    changedAt: STAMP,
    owed: { coverage: false, docs: false },
    unbound,
  }),
];

function heldBy(states: Record<string, string>) {
  const started: [string, string[]][] =
    Object.keys(states).length > 0 ? [["/edge-switch", progressOf({})]] : [];

  return {
    states,
    ledger: new Map<string, string[]>(started),
    behind: 0,
    locked: true,
    lockAsked: 0,
    lockGate: Promise.resolve(),
    loseLockOn: null as RegExp | null,
    transaction: [] as string[],
    owedFromAsk: 0,
    owedAsked: 0,
    open: [] as number[],
  };
}

const PHRASE_READS: [string, () => unknown][] = [
  [
    "/review/alignment/phrases?phrase=",
    () => ({ bindings: [{ ...B1, property: utopia.b1BoundTo }], total: 1 }),
  ],
  [
    "/review/alignment/phrases?",
    () => ({ bindings: utopia.bound, total: utopia.bound.length }),
  ],
  ["/jobs/queue", () => ({ queued: 0, scheduled: 0, running: 0, kinds: [] })],
  ["/ontology/relation-types/", () => ({ facts: [], total: 0 })],
  [
    "/ontology",
    () => ({
      entity_types: [],
      relation_types: [{ id: "rt-7", key: "covers", label: "covers" }],
    }),
  ],
];

function utopiaAnswer(
  method: string,
  path: string,
  body: string,
): [number, unknown] {
  if (path.includes("/review/alignment/phrases/")) {
    return decided(body);
  }

  if (lateRead && path.includes(lateRead)) {
    return [504, { error: "the read ran past its timeout", code: "timed_out" }];
  }
  const read = PHRASE_READS.find(([part]) => path.includes(part));

  return [200, read && method === "GET" ? read[1]() : { result: "deleted" }];
}

function decided(body: string): [number, unknown] {
  if (utopia.refuseBinding) {
    return [422, { code: "relation_written_as_edges" }];
  }
  utopia.bound = body === "{}" ? [] : [B1];

  return [202, { ok: true }];
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";

    req.on("data", (chunk) => (body += String(chunk)));
    req.on("end", () => {
      const [status, json] = utopiaAnswer(
        req.method ?? "",
        req.url ?? "",
        body,
      );

      utopiaCalls.push(`${req.method} ${req.url} ${body}`.trim());
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(json));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.UTOPIA_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

const stamped = (progress: string) => [
  JSON.stringify({ ...JSON.parse(progress), changedAt: STAMP }),
];

const LEDGER_WRITES: [RegExp, (params: unknown[]) => void][] = [
  [
    /UPDATE lore\.repos\s+SET settings/,
    ([, states]) => {
      held.states = JSON.parse(states as string);
      held.transaction.push("states");
    },
  ],
  [
    /jsonb_build_object\('changedAt'/,
    ([, path, progress]) => {
      held.ledger.set(path as string, stamped(progress as string));
      held.transaction.push("progress");
    },
  ],
  [
    /jsonb_build_object\('quietAt'/,
    ([, path]) => {
      const progress = JSON.parse(held.ledger.get(path as string)?.[0] ?? "{}");

      held.ledger.set(path as string, [
        JSON.stringify({ ...progress, quietAt: QUIET }),
      ]);
    },
  ],
  [/SELECT \$1, '\/edge-switch-files'/, () => held.transaction.push("files")],
  [
    /INSERT INTO lore\.utopia_pushed_items/,
    ([, path, ids]) => {
      held.ledger.set(path as string, Array.isArray(ids) ? ids : [ids]);
    },
  ],
];

const LEDGER_READS: [RegExp, (params: unknown[]) => unknown[]][] = [
  [/pg_try_advisory_lock/, () => [{ locked: held.locked }]],
  [/edge_relations' AS states/, () => [{ states: held.states }]],
  [
    /->>'kb_id' AS kb_id/,
    () => [{ kb_id: (repoSettings.utopia as { kb_id?: string })?.kb_id }],
  ],
  [
    /FROM lore\.utopia_kind_sources/,
    ([, kind]) => [{ id: `src-${kind}`, key: `utp_${kind}`, kbId: "kb-1" }],
  ],
  [
    /FROM pipeline\.coverage_mirror_parts/,
    () => {
      held.owedAsked += 1;

      return held.owedFromAsk > 0 && held.owedAsked >= held.owedFromAsk
        ? [{}]
        : [];
    },
  ],
  [
    /WITH files AS/,
    () =>
      ["a.test.ts", "b.test.ts"]
        .slice(0, held.behind)
        .map((path) => ({ path, behind: held.behind })),
  ],
  [/AS open\b/, () => [{ open: held.open.shift() ?? 0 }]],
  [
    /SELECT key FROM \(/,
    () =>
      [...held.ledger]
        .filter(([path, ids]) => path.startsWith("/edge-sets") && ids.length)
        .map(([path]) => ({ key: path.slice(path.indexOf(":") + 1) })),
  ],
  [
    /SELECT external_ids FROM lore\.utopia_pushed_items/,
    ([, path]) =>
      held.ledger.has(path as string)
        ? [{ external_ids: held.ledger.get(path as string) }]
        : [],
  ],
  [/FROM lore\.repos/, () => [{ full_name: "re-cinq/lore" }]],
];

function poolHolding() {
  const pool = makePool();
  const query = async (sql: string, params: unknown[] = []) => {
    await beforeAnswer(pool, sql);
    LEDGER_WRITES.find(([shape]) => shape.test(sql))?.[1](params);

    return {
      rows: LEDGER_READS.find(([shape]) => shape.test(sql))?.[1](params) ?? [],
    };
  };

  pool.query.mockImplementation(query);
  pool.__client.query.mockImplementation(query);

  return pool;
}

async function beforeAnswer(pool: MockPool, sql: string): Promise<void> {
  held.transaction.push(
    ...(/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql) ? [sql] : []),
  );

  if (/pg_try_advisory_lock/.test(sql)) {
    held.lockAsked += 1;
    await held.lockGate;
  }

  if (held.loseLockOn?.test(sql)) {
    pool.__client.on.mock.calls.forEach(([, onError]) =>
      onError(new Error("connection terminated")),
    );
  }
}

const switchOver = (payload?: unknown, pool: unknown = poolHolding()) =>
  buildServer(() => pool as never).inject({
    method: "POST",
    url: "/api/repos/re-cinq/lore/utopia/edge-switch",
    headers: AUTH,
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

const progressHeld = () =>
  JSON.parse(held.ledger.get("/edge-switch")?.[0] ?? "null");

describe("POST /api/repos/{owner}/{repo}/utopia/edge-switch", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.UTOPIA_TOKEN = "utp_pat_lore";
    repoSettings = SETTINGS;
    utopiaCalls.length = 0;
    utopia = { bound: [B1], refuseBinding: false, b1BoundTo: null };
    held = heldBy({});
    lateRead = null;
  });
  afterEach(() => {
    process.env = {
      ...originalEnv,
      UTOPIA_API_URL: process.env.UTOPIA_API_URL,
    };
  });

  it("sets covers of re-cinq/lore to draining with the stamped progress in one transaction, and waits for the 2 test files behind", async () => {
    held.behind = 2;
    const res = await switchOver({ target: { covers: "edges" } });

    expect({ status: res.statusCode, body: res.result }).toEqual({
      status: 200,
      body: {
        states: { covers: "draining" },
        target: { covers: "edges" },
        done: false,
        waiting: `2 test files not reported since ${QUIET} (a.test.ts; b.test.ts); the next full test report of the default branch writes them`,
        steps: ["covers: statements → draining"],
      },
    });
    expect(held.transaction).toEqual([
      "BEGIN",
      "progress",
      "files",
      "states",
      "COMMIT",
    ]);
    expect(progressHeld()).toEqual({
      quietAt: QUIET,
      owed: { coverage: true, docs: false },
      unbound: {},
      changedAt: STAMP,
    });
  });

  it("asks Utopia for the queue, records and unbinds b-1 with Lore's token, counts the statement facts of covers after it, and sets covers to writing", async () => {
    held = heldBy({ covers: "draining" });
    const res = await switchOver({ target: { covers: "writing" } });

    expect((res.result as { steps: string[] }).steps).toEqual([
      "unbound 1 phrases of covers",
      "covers: draining → writing",
    ]);
    expect(utopiaCalls.slice(0, 7)).toEqual([
      "GET /api/v1/kbs/kb-1/jobs/queue",
      "GET /api/v1/kbs/kb-1/review/alignment/phrases?property=covers&limit=500&offset=0",
      "POST /api/v1/kbs/kb-1/review/alignment/phrases/b-1 {}",
      "GET /api/v1/kbs/kb-1/jobs/queue",
      "GET /api/v1/kbs/kb-1/review/alignment/phrases?property=covers&limit=500&offset=0",
      "GET /api/v1/kbs/kb-1/ontology",
      "GET /api/v1/kbs/kb-1/ontology/relation-types/rt-7/facts?origin=statement&per=1",
    ]);
    expect(progressHeld().unbound).toEqual({
      covers: [
        { id: "b-1", phrase: "covers", direction: "reverse", marks: null },
      ],
    });
  });

  it("deletes the sets the ledger holds for a.test.ts and specs/a.md, binds b-1 to covers again as reverse, and sets covers back to statements", async () => {
    held = heldBy({ covers: "draining" });
    held.ledger.set("/edge-sets:test:a.test.ts", ["test:a.test.ts>src/a.ts"]);
    held.ledger.set("/edge-sets-open:doc:specs/a.md", ["-doc:specs/a.md"]);
    held.ledger.set("/edge-switch", progressOf({ covers: [B1] }));
    utopia.bound = [];
    const res = await switchOver({ target: {} });

    expect(res.result).toMatchObject({
      states: {},
      steps: [
        "deleted the edge sets the ledger held for 2 files",
        "bound 1 phrases of covers again",
        "covers: draining → statements",
      ],
    });
    expect(utopiaCalls.filter((call) => /^(DELETE|POST)/.test(call))).toEqual([
      "DELETE /api/v1/sources/src-test-coverage/edge-sets?set=test%3Aa.test.ts%3Esrc%2Fa.ts",
      "DELETE /api/v1/sources/src-test-coverage/edge-sets?set=doc%3Aspecs%2Fa.md",
      'POST /api/v1/kbs/kb-1/review/alignment/phrases/b-1 {"property":"covers","direction":"reverse"}',
    ]);
    expect([
      held.ledger.get("/edge-sets:test:a.test.ts"),
      held.ledger.get("/edge-sets-open:doc:specs/a.md"),
      progressHeld().unbound,
    ]).toEqual([[], [], {}]);
  });

  it("sends no binding for b-1 when Utopia lists it as bound to implemented_by now, and drops it from the record", async () => {
    held = heldBy({ covers: "draining" });
    held.ledger.set("/edge-switch", progressOf({ covers: [B1] }));
    utopia = { bound: [], refuseBinding: false, b1BoundTo: "implemented_by" };
    const res = await switchOver({ target: {} });

    expect((res.result as { steps: string[] }).steps).toEqual([
      "left 1 phrases of covers as they stand: bound to another relation since",
      "covers: draining → statements",
    ]);
    expect(utopiaCalls.filter((call) => call.startsWith("POST"))).toEqual([]);
    expect(utopiaCalls).toContain(
      "GET /api/v1/kbs/kb-1/review/alignment/phrases?phrase=covers&limit=500&offset=0",
    );
  });

  it("answers 200 and waits, with b-1 unbound and covers still at draining, when Utopia answers 504 timed_out to the count of covers' statement facts", async () => {
    held = heldBy({ covers: "draining" });
    lateRead = "/ontology/relation-types/";
    const res = await switchOver({ target: { covers: "writing" } });

    expect({ status: res.statusCode, body: res.result }).toMatchObject({
      status: 200,
      body: {
        states: { covers: "draining" },
        done: false,
        waiting:
          "Utopia did not answer the facts of covers in time; call again",
        steps: ["unbound 1 phrases of covers"],
      },
    });
  });

  it("answers 200 and waits when Utopia answers 504 to the queue read of kb-1", async () => {
    held = heldBy({ covers: "draining" });
    lateRead = "/jobs/queue";
    const late = await switchOver({ target: { covers: "writing" } });

    expect([
      late.statusCode,
      (late.result as { waiting: string }).waiting,
    ]).toEqual([200, "Utopia did not answer its queue in time; call again"]);
  });

  it("answers 200 and waits, with no binding sent, when Utopia answers 504 to the lookup of the phrase covers on the way back", async () => {
    held = heldBy({ covers: "draining" });
    held.ledger.set("/edge-switch", progressOf({ covers: [B1] }));
    utopia.bound = [];
    lateRead = "/phrases?phrase=";
    const late = await switchOver({ target: {} });

    expect([
      late.statusCode,
      (late.result as { waiting: string }).waiting,
      utopiaCalls.filter((call) => call.startsWith("POST")),
    ]).toEqual([
      200,
      "Utopia did not answer the phrase covers in time; call again",
      [],
    ]);
  });

  it("keeps covers at draining when Utopia answers 422 relation_written_as_edges to the binding of b-1", async () => {
    held = heldBy({ covers: "draining" });
    held.ledger.set("/edge-switch", progressOf({ covers: [B1] }));
    utopia = { bound: [], refuseBinding: true, b1BoundTo: null };
    const res = await switchOver({ target: {} });

    expect({ status: res.statusCode, body: res.result }).toMatchObject({
      status: 200,
      body: {
        states: { covers: "draining" },
        waiting:
          "Utopia still holds covers in an edge set and binds no phrase to it; push the repository again",
      },
    });
  });

  it("publishes the request body of the edge-switch route as not required", () => {
    const contract = JSON.parse(readFileSync(openApiArtifactPath(), "utf8"));
    const { requestBody } =
      contract.paths["/api/repos/{owner}/{repo}/utopia/edge-switch"].post;

    expect(requestBody.required).toBe(false);
  });

  it("takes the target covers at draining from LORE_UTOPIA_EDGE_RELATIONS=covers:drain when the call names none", async () => {
    process.env.LORE_UTOPIA_EDGE_RELATIONS = "covers:drain";
    const res = await switchOver();

    expect(res.result).toMatchObject({
      states: { covers: "draining" },
      target: { covers: "draining" },
      done: true,
    });
  });

  it("answers 400 impossible_target for validated_by ahead of covers, and 400 for a state that is none, changing nothing", async () => {
    const ahead = await switchOver({
      target: { validated_by: "edges", violated_by: "edges" },
    });
    const unknown = await switchOver({ target: { covers: "drained" } });

    expect([
      ahead.statusCode,
      (ahead.result as { code?: string }).code,
      unknown.statusCode,
      held.states,
    ]).toEqual([400, "impossible_target", 400, {}]);
  });

  it("answers 409 switch_running and changes nothing while another call switches re-cinq/lore over", async () => {
    held.locked = false;
    const res = await switchOver({ target: { covers: "edges" } });

    expect([
      res.statusCode,
      (res.result as { code?: string }).code,
      held.states,
    ]).toEqual([409, "switch_running", {}]);
  });

  it("answers 409 switch_running for acme/widgets while this lore-api is switching re-cinq/lore over, and switches it over once that call has answered", async () => {
    const pool = poolHolding();
    let answerLock: () => void = () => undefined;

    held.lockGate = new Promise<void>((resolve) => {
      answerLock = resolve;
    });
    const first = switchOver({ target: {} }, pool);
    const other = () =>
      buildServer(() => pool as never).inject({
        method: "POST",
        url: "/api/repos/acme/widgets/utopia/edge-switch",
        headers: AUTH,
        payload: { target: {} },
      });

    await vi.waitFor(() => expect(held.lockAsked).toBe(1));
    const refused = await other();

    answerLock();
    await first;
    const after = await other();

    expect([
      refused.statusCode,
      (refused.result as { code?: string; detail?: string }).code,
      after.statusCode,
    ]).toEqual([409, "switch_running", 200]);
  });

  it("writes the change of covers on the connection that holds the switch-over's lock: the call takes no more connections from the pool than one that changes nothing", async () => {
    const pool = poolHolding();

    await switchOver({ target: {} }, pool);
    const unchanged = pool.connect.mock.calls.length;

    await switchOver({ target: { covers: "draining" } }, pool);

    expect([held.states, pool.connect.mock.calls.length]).toEqual([
      { covers: "draining" },
      2 * unchanged,
    ]);
  });

  it("answers 503 switch_lock_lost and leaves covers at statements when the connection that holds the lock reports an error before the change", async () => {
    held.loseLockOn = /edge_relations' AS states/;
    const res = await switchOver({ target: { covers: "edges" } });

    expect([
      res.statusCode,
      (res.result as { code?: string }).code,
      held.states,
      held.transaction,
    ]).toEqual([503, "switch_lock_lost", {}, []]);
  });

  it("answers 503 switch_lock_lost and neither records b-1 nor unbinds it when the connection that holds the lock reports an error before the record", async () => {
    held = heldBy({ covers: "draining" });
    held.loseLockOn = /edge_relations' AS states/;
    const res = await switchOver({ target: { covers: "writing" } });

    expect([
      res.statusCode,
      progressHeld().unbound,
      utopiaCalls.filter((call) => call.startsWith("POST")),
    ]).toEqual([503, {}, []]);
  });

  it("answers 503 switch_lock_lost and sends Utopia no unbinding of b-1 when the lock is lost while b-1 is recorded", async () => {
    held = heldBy({ covers: "draining" });
    held.loseLockOn = /ARRAY\[\$3::jsonb::text\]/;
    const res = await switchOver({ target: { covers: "writing" } });

    expect([
      res.statusCode,
      utopiaCalls.filter((call) => call.startsWith("POST")),
    ]).toEqual([503, []]);
  });

  it("answers 503 switch_lock_lost and deletes no set of a.test.ts when the lock is lost before the cleanup of the way back", async () => {
    held = heldBy({ covers: "draining" });
    held.ledger.set("/edge-sets:test:a.test.ts", ["test:a.test.ts>src/a.ts"]);
    held.loseLockOn = /FROM pipeline\.coverage_mirror_parts/;
    const res = await switchOver({ target: {} });

    expect([
      res.statusCode,
      utopiaCalls.filter((call) => call.startsWith("DELETE")),
    ]).toEqual([503, []]);
  });

  it("records b-1 on the connection that holds the lock: the pool itself is asked for no ledger write", async () => {
    held = heldBy({ covers: "draining" });
    const pool = poolHolding();

    await switchOver({ target: { covers: "writing" } }, pool);
    const writes = pool.query.mock.calls.filter(([sql]) =>
      /INSERT INTO lore\.utopia_pushed_items|quietAt/.test(sql as string),
    );

    expect([progressHeld().unbound.covers.length, writes]).toEqual([1, []]);
  });

  it("rolls the change of covers back and waits when a part of a test report is owed by the time the edge-state lock is held", async () => {
    held.owedFromAsk = 2;
    const res = await switchOver({ target: { covers: "edges" } });

    expect([
      (res.result as { waiting: string }).waiting,
      held.states,
      held.transaction,
    ]).toEqual([
      "a test report of the repository is still being mirrored; its states change between reports, and the files count from the report after it",
      {},
      ["BEGIN", "ROLLBACK"],
    ]);
  });

  it("rolls the change of covers to edges back and waits when 2 sets are open by the time the edge-state lock is held, though none was when they were counted", async () => {
    held = heldBy({ covers: "writing" });
    utopia.bound = [];
    held.open = [0, 2];
    const res = await switchOver({ target: { covers: "edges" } });

    expect([
      (res.result as { waiting: string }).waiting,
      held.states,
      held.transaction,
    ]).toEqual([
      "a file write that ended as the states were to change left an edge set open; the next push of its file writes it again",
      { covers: "writing" },
      ["BEGIN", "ROLLBACK"],
    ]);
  });

  it("answers 409 utopia_not_set_up when the deployment holds no UTOPIA_TOKEN, and sets no knowledge base up for re-cinq/lore, which has none, though the deployment could", async () => {
    delete process.env.UTOPIA_TOKEN;
    const noToken = await switchOver({ target: { covers: "edges" } });

    process.env.UTOPIA_TOKEN = "utp_pat_lore";
    repoSettings = {};
    process.env.UTOPIA_WORKSPACE_ID = "ws-1";
    const noBase = await switchOver({ target: { covers: "edges" } });

    expect(
      [noToken, noBase].map((res) => [
        res.statusCode,
        (res.result as { code?: string }).code,
      ]),
    ).toEqual([
      [409, "utopia_not_set_up"],
      [409, "utopia_not_set_up"],
    ]);
    expect(utopiaCalls).toEqual([]);
  });

  it("answers 404 for a repo Lore does not hold and 503 when UTOPIA_API_URL is unset", async () => {
    const unknown = await switchOver({ target: {} }, makePool());
    const url = process.env.UTOPIA_API_URL;

    delete process.env.UTOPIA_API_URL;
    const off = await switchOver({ target: {} });

    process.env.UTOPIA_API_URL = url;

    expect([unknown.statusCode, off.statusCode]).toEqual([404, 503]);
  });
});
