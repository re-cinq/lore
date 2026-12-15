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
import { createServer, type Server } from "node:http";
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

const MIRRORED = [
  { name: "o/r", kb_id: "kb-repo" },
  { name: "org/memory", kb_id: "kb-memory" },
];

const WORKSPACE_KBS = [
  { id: "kb-team", name: "team-docs", visibility: "open", is_default: false },
  { id: "kb-repo", name: "o/r", visibility: "open", is_default: false },
  {
    id: "kb-handbook",
    name: "Handbook",
    visibility: "open",
    is_default: false,
  },
  { id: "kb-memory", name: "org/memory", visibility: "open", is_default: true },
];

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} ${req.headers.authorization}`);
    req.resume();
    res.setHeader("content-type", "application/json");
    res.statusCode = req.url === "/api/v1/workspaces/ws-lore/kbs" ? 200 : 404;
    res.end(JSON.stringify(WORKSPACE_KBS));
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

const poolHoldingMirrors = () => {
  const pool = makePool();

  pool.query.mockImplementation(async (sql: string) => ({
    rows: /FROM lore\.utopia_bases/.test(sql) ? MIRRORED : [],
  }));

  return pool;
};

const linkableBases = () =>
  buildServer(() => poolHoldingMirrors() as never).inject({
    method: "GET",
    url: "/api/repos/o/r/utopia/linkable-bases",
    headers: AUTH,
  });

describe("GET /api/repos/{owner}/{repo}/utopia/linkable-bases", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env = { ...originalEnv, LORE_INGEST_TOKEN: LEGACY_TOKEN };
    Object.assign(process.env, {
      UTOPIA_TOKEN: "utp_pat_lore",
      UTOPIA_WORKSPACE_ID: "ws-lore",
    });
    seen.length = 0;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("lists Handbook and team-docs and leaves out o/r's own base and the org memory base that lore.utopia_bases holds", async () => {
    const res = await linkableBases();

    expect({ status: res.statusCode, body: res.result }).toEqual({
      status: 200,
      body: {
        bases: [
          { kb_id: "kb-handbook", name: "Handbook" },
          { kb_id: "kb-team", name: "team-docs" },
        ],
      },
    });
  });

  it("answers no bases and asks Utopia nothing when UTOPIA_WORKSPACE_ID is unset", async () => {
    delete process.env.UTOPIA_WORKSPACE_ID;
    const res = await linkableBases();

    expect({ status: res.statusCode, body: res.result, calls: seen }).toEqual({
      status: 200,
      body: { bases: [] },
      calls: [],
    });
  });
});
