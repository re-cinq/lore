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
let server: Server;

const STORED = [
  { name: "re-cinq/ada", kb_id: "kb-ada" },
  { name: "re-cinq/floor", kb_id: "kb-floor" },
  { name: "re-cinq/lore", kb_id: "kb-lore" },
];

const LORE = { user_id: "u-lore", email: "lore@example.test", role: "admin" };

const ADA = { user_id: "u-ada", email: "ada@example.test", role: "admin" };

const ANSWERS: Record<string, [number, unknown]> = {
  "GET /api/v1/kbs/kb-ada/members": [200, { members: [ADA] }],
  "GET /api/v1/kbs/kb-floor/members": [200, { members: [ADA, LORE] }],
  "PATCH /api/v1/kbs/kb-floor": [200, { id: "kb-floor" }],
  "GET /api/v1/kbs/kb-lore/members": [200, { members: [LORE] }],
  "PATCH /api/v1/kbs/kb-lore": [
    422,
    {
      code: "default_kb_open",
      error: "The default knowledge base stays open to everyone.",
    },
  ],
};

const OPEN_AT_START: Record<string, string> = {
  "kb-ada": "open",
  "kb-floor": "open",
  "kb-lore": "open",
};

let visibility: Record<string, string>;

const listing = (): [number, unknown] => [
  200,
  STORED.map((row) => ({
    id: row.kb_id,
    name: row.name,
    visibility: visibility[row.kb_id],
    is_default: row.kb_id === "kb-lore",
  })),
];

const answerOf = (req: IncomingMessage): [number, unknown] => {
  const key = `${req.method} ${req.url}`;

  if (key === "PATCH /api/v1/kbs/kb-floor") {
    visibility["kb-floor"] = "restricted";
  }

  return key === "GET /api/v1/workspaces/ws-lore/kbs"
    ? listing()
    : (ANSWERS[key] ?? [404, {}]);
};

const REFUSED_SESSION = "jwt-refused-session";

const EXPIRED_LORE_TOKEN = "utp_pat_expired";

const REFUSED_BEARERS = [REFUSED_SESSION, EXPIRED_LORE_TOKEN].map(
  (token) => `Bearer ${token}`,
);

const answerFor = (req: IncomingMessage): [number, unknown] =>
  REFUSED_BEARERS.includes(req.headers.authorization ?? "")
    ? [401, { error: "Not signed in or invalid credentials" }]
    : answerOf(req);

const callOf = (req: IncomingMessage) =>
  `${req.method} ${req.url} ${req.headers.authorization}`;

beforeAll(async () => {
  server = createServer((req, res) => {
    const [status, payload] = answerFor(req);

    seen.push(callOf(req));
    req.resume();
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
  originalEnv.UTOPIA_API_URL = `http://127.0.0.1:${addr.port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

const answeringRunLock = (
  pool: ReturnType<typeof makePool>,
  lockRows: unknown[],
) => {
  pool.__client.query.mockImplementation(async (sql: unknown) => ({
    rows: /pg_try_advisory_lock/.test(String(sql)) ? lockRows : [],
  }));

  return pool;
};

const holdingRunLock = (pool: ReturnType<typeof makePool>) =>
  answeringRunLock(pool, [{ locked: true }]);

const runLockHeldElsewhere = (pool: ReturnType<typeof makePool>) =>
  answeringRunLock(pool, [{ locked: false }]);

const poolHoldingBases = () => {
  const pool = holdingRunLock(makePool());

  pool.query.mockImplementation(async (sql: string) => ({
    rows: /FROM lore\.utopia_bases/.test(sql) ? STORED : [],
  }));

  return pool;
};

const asLore = (token = "utp_pat_lore") =>
  Object.assign(process.env, {
    UTOPIA_TOKEN: token,
    UTOPIA_WORKSPACE_ID: "ws-lore",
  });

const poolWithScopes = (scopes: string[]) => {
  const pool = makePool();

  pool.query.mockResolvedValue({ rows: [{ scopes }] });

  return pool;
};

const BODY = { session_token: "jwt-1", lore_email: "lore@example.test" };

const LORE_LISTS = "GET /api/v1/workspaces/ws-lore/kbs Bearer utp_pat_lore";

const STORED_TOKEN = { authorization: "Bearer lore_stored-token" };

const DANA = { github_id: "4242", login: "dana", repos: ["re-cinq/floor"] };

const NO_PERSON = { github_id: null, login: null, repos: [] };

const poolWithToken = (kind: string, maker: Record<string, unknown>) => {
  const pool = holdingRunLock(makePool());
  const token = {
    scopes: ["admin"],
    kind,
    ...maker,
    startedAt: new Date("2026-11-18T10:00:00Z"),
    expiresAt: null,
  };

  pool.query.mockImplementation(async (sql: string) => ({
    rows: /FROM lore\.utopia_bases/.test(sql) ? STORED : [token],
  }));

  return pool;
};

const restrict = (
  payload: Record<string, unknown>,
  headers: Record<string, string> = AUTH,
  pool = poolHoldingBases(),
) =>
  buildServer(() => pool as never).inject({
    method: "POST",
    url: "/api/utopia/bases/restrict",
    headers,
    payload,
  });

const consoleLines = () => {
  const lines: string[] = [];
  const record = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };

  vi.spyOn(console, "error").mockImplementation(record);
  vi.spyOn(console, "log").mockImplementation(record);
  vi.spyOn(console, "warn").mockImplementation(record);
  vi.spyOn(console, "info").mockImplementation(record);

  return lines;
};

const leaks = (texts: string[], secret: string) =>
  texts.some((text) => text.includes(secret));

describe("POST /api/utopia/bases/restrict", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env = { ...originalEnv, LORE_INGEST_TOKEN: LEGACY_TOKEN };
    visibility = { ...OPEN_AT_START };
    asLore();
    seen.length = 0;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("reads each base as the Lore token lists it, checks its members under the session token, patches it restricted and checks the Lore token still lists it, skips kb-ada without the Lore person, keeps the default kb-lore open, then lists ws-lore once more", async () => {
    const res = await restrict(BODY);

    expect({ status: res.statusCode, calls: seen }).toEqual({
      status: 200,
      calls: [
        LORE_LISTS,
        "GET /api/v1/kbs/kb-ada/members Bearer jwt-1",
        LORE_LISTS,
        "GET /api/v1/kbs/kb-floor/members Bearer jwt-1",
        "PATCH /api/v1/kbs/kb-floor Bearer jwt-1",
        LORE_LISTS,
        LORE_LISTS,
        "GET /api/v1/kbs/kb-lore/members Bearer jwt-1",
        "PATCH /api/v1/kbs/kb-lore Bearer jwt-1",
        LORE_LISTS,
      ],
    });
  });

  it("answers each base's outcome, then each base's state as the Lore token lists it", async () => {
    const res = await restrict(BODY);

    expect(res.result).toEqual({
      bases: [
        { ...STORED[0], outcome: "lore_not_member" },
        { ...STORED[1], outcome: "restricted" },
        {
          ...STORED[2],
          outcome: "stays_open",
          message: "422: default_kb_open",
        },
      ],
      visibility: [
        { ...STORED[0], state: "open" },
        { ...STORED[1], state: "restricted" },
        { ...STORED[2], state: "default" },
      ],
    });
  });

  it("patches nothing and answers each base refused and a visibility_error when the Lore token cannot list the bases", async () => {
    asLore(EXPIRED_LORE_TOKEN);
    const res = await restrict(BODY);

    expect({
      patched: seen.filter((call) => call.startsWith("PATCH")),
      body: res.result,
    }).toMatchObject({
      patched: [],
      body: {
        bases: [
          { outcome: "refused", message: "401" },
          { outcome: "refused", message: "401" },
          { outcome: "refused", message: "401" },
        ],
        visibility: [],
        visibility_error: "Lore's Utopia token could not list its bases: 401",
      },
    });
  });

  it("keeps a refused session token out of the answer and the logs", async () => {
    const lines = consoleLines();
    const res = await restrict({ ...BODY, session_token: REFUSED_SESSION });

    expect({
      outcomes: (res.result as { bases: { outcome: string }[] }).bases.map(
        (base) => base.outcome,
      ),
      leaked: leaks([res.payload, ...lines], REFUSED_SESSION),
    }).toEqual({
      outcomes: ["refused", "refused", "refused"],
      leaked: false,
    });
  });

  it("keeps an accepted session token out of the answer and the logs", async () => {
    const lines = consoleLines();
    const res = await restrict({ ...BODY, session_token: "jwt-kept-secret" });

    expect({
      status: res.statusCode,
      leaked: leaks([res.payload, ...lines], "jwt-kept-secret"),
    }).toEqual({ status: 200, leaked: false });
  });

  it("answers 400 to a session token with a newline, calls Utopia for nothing and keeps it out of the answer and the logs", async () => {
    const lines = consoleLines();
    const res = await restrict({
      ...BODY,
      session_token: "jwt-line\nsecret-part",
    });

    expect({
      status: res.statusCode,
      leaked: leaks([res.payload, ...lines], "secret-part"),
      calls: seen,
    }).toEqual({ status: 400, leaked: false, calls: [] });
  });

  it("answers 400 without a session token and calls Utopia for nothing", async () => {
    const res = await restrict({ lore_email: "lore@example.test" });

    expect({ status: res.statusCode, calls: seen }).toEqual({
      status: 400,
      calls: [],
    });
  });

  it("answers 400 without the Lore person's email and calls Utopia for nothing", async () => {
    const res = await restrict({ session_token: "jwt-1" });

    expect({ status: res.statusCode, calls: seen }).toEqual({
      status: 400,
      calls: [],
    });
  });

  it("answers 401 without a bearer and calls Utopia for nothing", async () => {
    const res = await restrict(BODY, {});

    expect({ status: res.statusCode, calls: seen }).toEqual({
      status: 401,
      calls: [],
    });
  });

  it("answers 403 to a token without the admin scope and calls Utopia for nothing", async () => {
    const res = await restrict(
      BODY,
      { authorization: "Bearer write-only" },
      poolWithScopes(["read", "write"]),
    );

    expect({ status: res.statusCode, calls: seen }).toEqual({
      status: 403,
      calls: [],
    });
  });

  it("answers 403 to a person's admin session, calls Utopia for nothing and names no base", async () => {
    const res = await restrict(BODY, STORED_TOKEN, poolWithToken("user", DANA));

    expect({
      status: res.statusCode,
      calls: seen,
      named: /kb-|re-cinq\//.test(res.payload),
    }).toEqual({ status: 403, calls: [], named: false });
  });

  it("answers 403 to an admin token a person minted, calls Utopia for nothing and names no base", async () => {
    const res = await restrict(
      BODY,
      STORED_TOKEN,
      poolWithToken("service", DANA),
    );

    expect({
      status: res.statusCode,
      calls: seen,
      named: /kb-|re-cinq\//.test(res.payload),
    }).toEqual({ status: 403, calls: [], named: false });
  });

  it("restricts with an admin token minted without a person", async () => {
    const res = await restrict(
      BODY,
      STORED_TOKEN,
      poolWithToken("service", NO_PERSON),
    );

    expect({
      status: res.statusCode,
      patched: seen.filter((call) => call.startsWith("PATCH")).length,
    }).toEqual({ status: 200, patched: 2 });
  });

  it("answers 409 restrict_running and calls Utopia for nothing while another call holds the run lock", async () => {
    const pool = runLockHeldElsewhere(poolHoldingBases());
    const res = await restrict(BODY, AUTH, pool);

    expect({
      status: res.statusCode,
      code: (res.result as { code?: string }).code,
      calls: seen,
    }).toEqual({ status: 409, code: "restrict_running", calls: [] });
  });

  it("takes the run lock on one connection, releases it after the run and drops that connection", async () => {
    const pool = poolHoldingBases();

    await restrict(BODY, AUTH, pool);

    expect({
      locking: pool.__client.query.mock.calls.map(([sql]) =>
        String(sql).replace(/\(.*/, ""),
      ),
      released: pool.__client.release.mock.calls.map(([closing]) =>
        Boolean(closing),
      ),
    }).toEqual({
      locking: ["SELECT pg_try_advisory_lock", "SELECT pg_advisory_unlock"],
      released: [true],
    });
  });

  it("answers 503 and calls Utopia for nothing when UTOPIA_API_URL is unset", async () => {
    delete process.env.UTOPIA_API_URL;
    const res = await restrict(BODY);

    expect({ status: res.statusCode, calls: seen }).toEqual({
      status: 503,
      calls: [],
    });
  });

  it("answers 503 and calls Utopia for nothing on a deployment without UTOPIA_TOKEN", async () => {
    delete process.env.UTOPIA_TOKEN;
    const res = await restrict(BODY);

    expect({ status: res.statusCode, calls: seen }).toEqual({
      status: 503,
      calls: [],
    });
  });
});
