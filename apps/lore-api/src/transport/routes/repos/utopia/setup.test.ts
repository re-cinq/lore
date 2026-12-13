import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { buildServer } from "../../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };
const seen: string[] = [];
const createdBases: unknown[] = [];
let server: Server;

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = "";

    req.on("data", (chunk) => (body += String(chunk)));
    req.on("end", () => resolve(body));
  });

const RESTRICTED_NEW = {
  id: "kb-new",
  name: "re-cinq/lore",
  visibility: "restricted",
};

const ANSWERS: Record<string, unknown> = {
  "GET /api/v1/workspaces/ws-1/kbs": [
    { id: "kb-other", name: "re-cinq/floor", visibility: "restricted" },
  ],
  "POST /api/v1/workspaces/ws-1/kbs": RESTRICTED_NEW,
  "GET /api/v1/workspaces/ws-2/kbs": [
    { id: "kb-1", name: "re-cinq/lore", visibility: "restricted" },
  ],
  "GET /api/v1/workspaces/ws-empty/kbs": [],
  "POST /api/v1/workspaces/ws-empty/kbs": RESTRICTED_NEW,
  "GET /api/v1/workspaces/ws-default/kbs": [
    { id: "kb-default", name: "re-cinq/lore", is_default: true },
  ],
  "POST /api/v1/workspaces/ws-default/kbs": RESTRICTED_NEW,
  "GET /api/v1/workspaces/ws-open/kbs": [
    { id: "kb-open", name: "re-cinq/lore", visibility: "open" },
  ],
  "GET /api/v1/workspaces/ws-left-open/kbs": [
    { id: "kb-other", name: "re-cinq/floor", visibility: "restricted" },
  ],
  "POST /api/v1/workspaces/ws-left-open/kbs": {
    id: "kb-left-open",
    name: "re-cinq/lore",
    visibility: "open",
  },
  "POST /api/v1/kbs/kb-new/ontology/imports": { import_id: "imp-1", plan: {} },
  "POST /api/v1/kbs/kb-1/ontology/imports": { import_id: "imp-2", plan: {} },
};

const answerOf = (
  req: IncomingMessage,
  body: string,
): { call: string; status: number; payload: unknown } => {
  const key = `${req.method} ${req.url}`;
  const bound = /\/kind-words\/(\w+)$/.exec(req.url ?? "");

  if (bound) {
    return {
      call: `bind ${bound[1]} ${body}`,
      status: 200,
      payload: { ok: true },
    };
  }

  return {
    call: key,
    status: key in ANSWERS ? 200 : 404,
    payload: ANSWERS[key] ?? {},
  };
};

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await readBody(req);
    const { call, status, payload } = answerOf(req, body);

    if (/^POST .*\/kbs$/.test(call)) {
      createdBases.push(JSON.parse(body));
    }

    seen.push(call);
    res.setHeader("content-type", "application/json");
    res.statusCode = status;
    res.end(JSON.stringify(payload));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();

  enforceTrue(
    !(addr === null || typeof addr === "string"),
    Error,
    "no server address",
  );
  process.env.UTOPIA_API_URL = `http://127.0.0.1:${addr.port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

const storedRows = (sql: string, storedKbId: string | null) =>
  /SELECT kb_id FROM lore\.utopia_bases/.test(sql) && storedKbId
    ? [{ kb_id: storedKbId }]
    : [];

const poolWith = (
  settings: Record<string, unknown> | null,
  storedKbId: string | null = null,
) => {
  const pool = makePool();

  pool.query.mockImplementation(async (sql: string) => ({
    rows: /FROM lore\.repos/.test(sql)
      ? [{ settings }]
      : storedRows(sql, storedKbId),
  }));

  return pool;
};

const setup = (pool: unknown, workspaceId: string, sessionToken = "jwt-1") =>
  buildServer(() => pool as never).inject({
    method: "POST",
    url: "/api/repos/re-cinq/lore/utopia/setup",
    headers: AUTH,
    payload: { session_token: sessionToken, workspace_id: workspaceId },
  });

const paramsOf = (pool: ReturnType<typeof makePool>, statement: RegExp) =>
  pool.query.mock.calls
    .filter(([sql]) => statement.test(String(sql)))
    .map(([, params]) => params as string[]);

const writtenSettings = (pool: ReturnType<typeof makePool>) =>
  paramsOf(pool, /UPDATE lore\.repos/).map(([json]) => ({
    utopia: JSON.parse(json),
  }));

const savedBases = (pool: ReturnType<typeof makePool>) =>
  paramsOf(pool, /INSERT INTO lore\.utopia_bases/);

const nonBindCalls = () => seen.filter((call) => !call.startsWith("bind "));

describe("POST /api/repos/{owner}/{repo}/utopia/setup", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    seen.length = 0;
    createdBases.length = 0;
  });
  afterEach(() => {
    process.env = {
      ...originalEnv,
      UTOPIA_API_URL: process.env.UTOPIA_API_URL,
    };
  });

  it("creates the knowledge base, imports the ontology, binds the eighteen kind words, creates no source, and saves kb-new to lore.utopia_bases and settings", async () => {
    const pool = poolWith({ auto_review: true });
    const res = await setup(pool, "ws-1");

    expect({
      status: res.statusCode,
      body: res.result,
      calls: seen.filter((call) => !call.startsWith("bind ")),
      bound: seen.filter((call) => call.startsWith("bind ")).length,
      statementBound: seen.includes('bind Statement {"class":"statement"}'),
      written: writtenSettings(pool),
      saved: savedBases(pool),
    }).toEqual({
      status: 200,
      body: { kb_id: "kb-new", ontology_version: 13 },
      calls: [
        "GET /api/v1/workspaces/ws-1/kbs",
        "POST /api/v1/workspaces/ws-1/kbs",
        "POST /api/v1/kbs/kb-new/ontology/imports",
      ],
      bound: 18,
      statementBound: true,
      written: [{ utopia: { kb_id: "kb-new", ontology_version: 13 } }],
      saved: [["re-cinq/lore", "kb-new"]],
    });
  });

  it("finds kb-1 by the name re-cinq/lore in ws-2, creates no knowledge base, and saves kb-1", async () => {
    const pool = poolWith({ utopia: { kb_id: "kb-1" } });
    const res = await setup(pool, "ws-2");

    expect({
      body: res.result,
      calls: seen.filter((call) => !call.startsWith("bind ")),
      saved: savedBases(pool),
    }).toEqual({
      body: { kb_id: "kb-1", ontology_version: 13 },
      calls: [
        "GET /api/v1/workspaces/ws-2/kbs",
        "POST /api/v1/kbs/kb-1/ontology/imports",
      ],
      saved: [["re-cinq/lore", "kb-1"]],
    });
  });

  it("creates re-cinq/lore restricted", async () => {
    await setup(poolWith({}), "ws-1");

    expect(createdBases).toMatchObject([
      { name: "re-cinq/lore", visibility: "restricted" },
    ]);
  });

  it("creates an open placeholder base before the restricted re-cinq/lore base in a workspace that holds no base", async () => {
    const res = await setup(poolWith({}), "ws-empty");

    expect({ body: res.result, created: createdBases }).toMatchObject({
      body: { kb_id: "kb-new" },
      created: [
        { name: "Workspace default (kept empty by Lore)", visibility: "open" },
        { name: "re-cinq/lore", visibility: "restricted" },
      ],
    });
  });

  it("passes over the workspace's default base named re-cinq/lore and records a new restricted base", async () => {
    const pool = poolWith({});
    const res = await setup(pool, "ws-default");

    expect({ body: res.result, created: createdBases }).toMatchObject({
      body: { kb_id: "kb-new" },
      created: [{ name: "re-cinq/lore", visibility: "restricted" }],
    });
  });

  it("answers 409 utopia_base_open for an open base named re-cinq/lore, imports nothing into it and saves nothing", async () => {
    const pool = poolWith({});
    const res = await setup(pool, "ws-open");

    expect({
      status: res.statusCode,
      code: JSON.parse(res.payload).code,
      calls: nonBindCalls(),
      saved: savedBases(pool),
    }).toEqual({
      status: 409,
      code: "utopia_base_open",
      calls: ["GET /api/v1/workspaces/ws-open/kbs"],
      saved: [],
    });
  });

  it("answers 409 utopia_base_open when the base Utopia created comes back open, and saves nothing", async () => {
    const pool = poolWith({});
    const res = await setup(pool, "ws-left-open");

    expect({
      status: res.statusCode,
      error: JSON.parse(res.payload).error,
      saved: savedBases(pool),
    }).toEqual({
      status: 409,
      error: expect.stringContaining("kb-left-open is open"),
      saved: [],
    });
  });

  it("keeps the stored kb-1 and creates no base", async () => {
    const pool = poolWith({}, "kb-1");
    const res = await setup(pool, "ws-2");

    expect({ body: res.result, created: createdBases }).toEqual({
      body: { kb_id: "kb-1", ontology_version: 13 },
      created: [],
    });
  });

  it("answers 409 utopia_base_not_listed when the stored kb-stored is not listed for the session, and creates and saves nothing", async () => {
    const pool = poolWith({}, "kb-stored");
    const res = await setup(pool, "ws-1");

    expect({
      status: res.statusCode,
      code: JSON.parse(res.payload).code,
      calls: nonBindCalls(),
      saved: savedBases(pool),
    }).toEqual({
      status: 409,
      code: "utopia_base_not_listed",
      calls: ["GET /api/v1/workspaces/ws-1/kbs"],
      saved: [],
    });
  });

  it("answers 409 utopia_base_open for the stored workspace default base, and creates and saves nothing", async () => {
    const pool = poolWith({}, "kb-default");
    const res = await setup(pool, "ws-default");

    expect({
      status: res.statusCode,
      code: JSON.parse(res.payload).code,
      created: createdBases,
      saved: savedBases(pool),
    }).toEqual({
      status: 409,
      code: "utopia_base_open",
      created: [],
      saved: [],
    });
  });

  it("answers 400 to a session token with a newline and calls Utopia for nothing", async () => {
    const res = await setup(poolWith({}), "ws-1", "jwt-line\nsecret-part");

    expect({
      status: res.statusCode,
      leaked: res.payload.includes("secret-part"),
      calls: seen,
    }).toEqual({ status: 400, leaked: false, calls: [] });
  });

  it("answers 404 for a repo Lore does not hold and calls Utopia for nothing", async () => {
    const res = await setup(makePool(), "ws-1");

    expect({ status: res.statusCode, calls: seen }).toEqual({
      status: 404,
      calls: [],
    });
  });

  it("answers 404 for re-cinq/lore when Lore holds the repo only as re-cinq/Lore, and sets up nothing", async () => {
    const pool = makePool();
    const held = "re-cinq/Lore";

    pool.query.mockImplementation(
      async (sql: string, params: string[] = []) => {
        const named = /lower\(full_name\)/.test(sql)
          ? held.toLowerCase() === String(params[0]).toLowerCase()
          : held === params[0];

        return {
          rows:
            /FROM lore\.repos/.test(sql) && named ? [{ full_name: held }] : [],
        };
      },
    );
    const res = await setup(pool, "ws-1");

    expect({
      status: res.statusCode,
      calls: seen,
      writes: paramsOf(
        pool,
        /UPDATE lore\.repos|INSERT INTO lore\.utopia_bases/,
      ),
    }).toEqual({ status: 404, calls: [], writes: [] });
  });

  it("answers 503 when UTOPIA_API_URL is unset", async () => {
    delete process.env.UTOPIA_API_URL;
    const res = await setup(poolWith({}), "ws-1");

    expect(res.statusCode).toBe(503);
  });

  it("answers 400 without a session token", async () => {
    const res = await buildServer(() => makePool() as never).inject({
      method: "POST",
      url: "/api/repos/re-cinq/lore/utopia/setup",
      headers: AUTH,
      payload: { workspace_id: "ws-1" },
    });

    expect(res.statusCode).toBe(400);
  });
});
