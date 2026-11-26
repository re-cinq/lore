import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { Pool } from "pg";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { visibilityOf, warnAboutUnrestrictedBases } from "./base-visibility.js";

const STORED = [
  { name: "re-cinq/floor", kb_id: "kb-floor" },
  { name: "re-cinq/lore", kb_id: "kb-lore" },
  { name: "re-cinq/memory", kb_id: "kb-memory" },
  { name: "re-cinq/utopia", kb_id: "kb-utopia" },
];

const LISTED = [
  { id: "kb-floor", name: "re-cinq/floor", visibility: "open" as const },
  { id: "kb-lore", name: "re-cinq/lore", visibility: "restricted" as const },
  {
    id: "kb-memory",
    name: "re-cinq/memory",
    visibility: "open" as const,
    is_default: true,
  },
];

const seen: string[] = [];
let listing: { status: number; body: unknown };
let server: Server;
let env: Record<string, string>;

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} ${req.headers.authorization}`);
    req.resume();
    res.setHeader("content-type", "application/json");
    res.statusCode = listing.status;
    res.end(JSON.stringify(listing.body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();

  enforceTrue(
    !(addr === null || typeof addr === "string"),
    Error,
    "no server address",
  );
  env = {
    UTOPIA_API_URL: `http://127.0.0.1:${addr.port}`,
    UTOPIA_TOKEN: "utp_pat_lore",
    UTOPIA_WORKSPACE_ID: "ws-lore",
  };
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  seen.length = 0;
  listing = { status: 200, body: LISTED };
});

const poolHolding = (rows: unknown[]) => {
  const pool = makePool();

  pool.query.mockResolvedValue({ rows });

  return pool as unknown as Pool;
};

const warningsFor = async (pool: Pool, deployment = env) => {
  const lines: string[] = [];

  await warnAboutUnrestrictedBases(pool, deployment, (line) =>
    lines.push(line),
  );

  return lines;
};

describe("visibilityOf", () => {
  it("names each stored base open, restricted, default or unreachable from what Lore's token lists", () => {
    expect(
      visibilityOf(STORED, LISTED).map((base) => [base.name, base.state]),
    ).toEqual([
      ["re-cinq/floor", "open"],
      ["re-cinq/lore", "restricted"],
      ["re-cinq/memory", "default"],
      ["re-cinq/utopia", "unreachable"],
    ]);
  });

  it("reads a listed base without a visibility as open", () => {
    expect(
      visibilityOf(STORED.slice(0, 1), [{ id: "kb-floor", name: "x" }]),
    ).toEqual([{ name: "re-cinq/floor", kb_id: "kb-floor", state: "open" }]);
  });
});

describe("warnAboutUnrestrictedBases", () => {
  it("logs one line for each of Lore's bases that is open, the workspace default or unreachable, listing ws-lore under the utp_pat_lore token", async () => {
    const lines = await warningsFor(poolHolding(STORED));

    expect({ lines, calls: seen }).toMatchObject({
      lines: [
        expect.stringMatching(
          /^\[utopia\] re-cinq\/floor \(kb-floor\) is open/,
        ),
        expect.stringMatching(/^\[utopia\] re-cinq\/memory .* default base/),
        expect.stringMatching(/^\[utopia\] re-cinq\/utopia .* not listed/),
      ],
      calls: ["GET /api/v1/workspaces/ws-lore/kbs Bearer utp_pat_lore"],
    });
  });

  it("logs nothing and calls Utopia for nothing on a deployment without UTOPIA_TOKEN", async () => {
    const lines = await warningsFor(poolHolding(STORED), {
      ...env,
      UTOPIA_TOKEN: "",
    });

    expect({ lines, calls: seen }).toEqual({ lines: [], calls: [] });
  });

  it("logs one line and does not throw when Utopia refuses the listing", async () => {
    listing = { status: 401, body: { error: "Unauthorized" } };

    expect(await warningsFor(poolHolding(STORED))).toEqual([
      expect.stringMatching(/^\[utopia\] cannot check .*401/),
    ]);
  });

  it("logs one line naming no part of a UTOPIA_TOKEN with a newline or a non-ASCII character, and sends nothing", async () => {
    const lines = [
      ...(await warningsFor(poolHolding(STORED), {
        ...env,
        UTOPIA_TOKEN: "utp_pat_line\nsecret-part",
      })),
      ...(await warningsFor(poolHolding(STORED), {
        ...env,
        UTOPIA_TOKEN: "utp_pat_line\u00e9secret-part",
      })),
    ];

    expect({
      leaked: lines.some((line) => /utp_pat|secret|part/.test(line)),
      lines: lines.length,
      calls: seen,
    }).toEqual({ leaked: false, lines: 2, calls: [] });
  });

  it("points the line for an open base at POST /api/utopia/bases/restrict", async () => {
    const lines = await warningsFor(poolHolding(STORED.slice(0, 1)));

    expect(lines).toEqual([
      expect.stringMatching(
        /is open: .* Restrict it with POST \/api\/utopia\/bases\/restrict\.$/,
      ),
    ]);
  });
});
