import { randomInt, randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import Hapi from "@hapi/hapi";
import { Pool } from "pg";
import {
  probeTestDatabase,
  testDatabase,
} from "@re-cinq/lore-shared/lib/test-database.js";
import { hashToken, mintApiToken } from "../../../work/tokens/mint-token.js";
import { bearerScope, registerBearerScope } from "../../http/bearer-scope.js";
import {
  REVOKE_SUPERSEDED,
  SUPERSEDED_AFTER_HOURS,
} from "../../http/ci-token-superseded.js";
import { registerRepoGuard } from "../../http/repo-guard.js";
import { repoCiTokenRoute } from "./ci-token.js";

const SHARED = "the-install-shared-token";
const STATIONS = "the-stations-own-token";
const ENV_KEYS = [
  "LORE_INGEST_TOKEN",
  "LORE_STATION_TOKEN",
  "LORE_CI_IDENTITY_TOKENS",
  "GITHUB_HOST",
] as const;
const HOUR_MS = 3_600_000;

interface TokenRow {
  id: string;
  token_hash: string;
  kind: string;
  scopes: string[];
  github_repo_id: string | null;
  handed_to_person: boolean;
  created_at: number;
  last_used: number | null;
  revoked: boolean;
}

interface RepoRow {
  full_name: string;
  github_id: string;
}

interface Tables {
  tokens: TokenRow[];
  repos: RepoRow[];
  now: () => number;
}

type Statement = (tables: Tables, params: unknown[], sql: string) => unknown[];

const activeCi = (tables: Tables, repoId: unknown) =>
  tables.tokens.filter(
    (t) => t.kind === "ci" && !t.revoked && t.github_repo_id === repoId,
  );

const STATEMENTS: Record<string, Statement> = {
  "UPDATE pipeline.api_tokens SET last_used": (tables, [hash]) => {
    const used = tables.tokens.filter(
      (t) => t.token_hash === hash && !t.revoked,
    );

    used.forEach((t) => (t.last_used = tables.now()));

    return used.map((t) => ({
      id: t.id,
      scopes: t.scopes,
      kind: t.kind,
      githubRepoId: t.github_repo_id,
      handedToPerson: t.handed_to_person,
      startedAt: new Date(t.created_at),
      expiresAt: null,
    }));
  },
  "UPDATE pipeline.api_tokens SET revoked_at": (tables, [repoId], sql) => {
    const handedOnly = sql.includes("AND handed_to_person");

    activeCi(tables, repoId)
      .filter((t) => !handedOnly || t.handed_to_person)
      .forEach((t) => (t.revoked = true));

    return [];
  },
  "UPDATE pipeline.api_tokens AS older": (tables, [usedId, hours]) => {
    const used = tables.tokens.find((t) => t.id === usedId);
    const cutoff = tables.now() - Number(hours) * HOUR_MS;

    if (used?.kind === "ci" && !used.handed_to_person) {
      activeCi(tables, used.github_repo_id)
        .filter((t) => t.created_at < used.created_at)
        .filter((t) => t.created_at < cutoff)
        .filter((t) => t.last_used === null || t.last_used < cutoff)
        .forEach((t) => (t.revoked = true));
    }

    return [];
  },
  "UPDATE pipeline.api_tokens SET created_at": (tables, [hours, repoIds]) => {
    tables.tokens
      .filter((t) => (repoIds as unknown[]).includes(t.github_repo_id))
      .forEach((t) => {
        t.created_at -= Number(hours) * HOUR_MS;
        t.last_used =
          t.last_used === null ? null : t.last_used - Number(hours) * HOUR_MS;
      });

    return [];
  },
  "INSERT INTO pipeline.api_tokens": (tables, params) => {
    const id = `token-${tables.tokens.length + 1}`;

    tables.tokens.push({
      id,
      token_hash: params[1] as string,
      kind: params[5] as string,
      scopes: params[2] as string[],
      github_repo_id: params[12] as string | null,
      handed_to_person: false,
      created_at: tables.now(),
      last_used: null,
      revoked: false,
    });

    return [{ id }];
  },
  "UPDATE pipeline.api_tokens SET handed_to_person": (tables, [id]) => {
    tables.tokens
      .filter((t) => t.id === id)
      .forEach((t) => (t.handed_to_person = true));

    return [];
  },
  "SELECT id FROM pipeline.api_tokens": (tables, [hash]) =>
    tables.tokens
      .filter((t) => t.token_hash === hash)
      .map((t) => ({ id: t.id })),
  "SELECT revoked_at IS NULL": (tables, [hash]) =>
    tables.tokens
      .filter((t) => t.token_hash === hash)
      .map((t) => ({ accepted: !t.revoked })),
  "INSERT INTO lore.repos": (tables, [owner, name, githubId]) => {
    tables.repos.push({
      full_name: `${owner as string}/${name as string}`,
      github_id: githubId as string,
    });

    return [];
  },
  "SELECT github_id FROM lore.repos": (tables, [fullName]) =>
    tables.repos.filter((r) => r.full_name === fullName),
  "SELECT full_name, default_branch FROM lore.repos": (tables, [githubId]) =>
    tables.repos
      .filter((r) => r.github_id === githubId)
      .map((r) => ({ full_name: r.full_name, default_branch: "main" })),
};

function doublePool(): Pool {
  let clock = Date.parse("2026-12-01T08:00:00Z");
  const tables: Tables = { tokens: [], repos: [], now: () => ++clock };
  const query = async (sql: string, params: unknown[] = []) => {
    const start = Object.keys(STATEMENTS).find((s) => sql.startsWith(s));

    return { rows: start ? STATEMENTS[start](tables, params, sql) : [] };
  };

  return { query, end: async () => {} } as unknown as Pool;
}

const TEST_DB = testDatabase();

async function pgAvailable(): Promise<{ ok: boolean; why: string }> {
  const probe = new Pool({ ...TEST_DB.config, connectionTimeoutMillis: 1000 });

  try {
    const { rows } = await probe.query<{ present: boolean }>(
      `SELECT count(*) = 1 AS present FROM pg_indexes
        WHERE schemaname = 'pipeline' AND indexname = 'api_tokens_repo_ci_active_idx'`,
    );

    return rows[0]?.present
      ? { ok: true, why: "" }
      : { ok: false, why: "migration 0159 is not applied" };
  } catch (err) {
    return { ok: false, why: `unreachable: ${(err as Error).message}` };
  } finally {
    await probe.end();
  }
}

const pgProbe = await probeTestDatabase(TEST_DB, pgAvailable);
const pgReady = pgProbe.ok;

describe("the CI token SQL is actually exercised", () => {
  it(
    pgReady
      ? "runs against a migrated Postgres"
      : `SKIPPED, ${pgProbe.why} (the double proves nothing about the SQL)`,
    () => {
      expect(pgReady || process.env.LORE_REQUIRE_PG_CONTRACT !== "1").toBe(
        true,
      );
    },
  );
});

type Asker = "stations" | "person" | "shared-token";

interface Site {
  pool: Pool;
  app: string;
  web: string;
  mint(asker: Asker, repo?: string): Promise<string>;
  writtenByAnOlderLoreApi(): Promise<string>;
  run(token: string, repo?: string): Promise<number>;
  accepted(...tokens: string[]): Promise<boolean[]>;
  hoursPass(hours: number): Promise<void>;
  close(): Promise<void>;
}

async function openSite(pool: Pool): Promise<Site> {
  const server = serverOn(pool);
  const owner = `acme-${randomInt(1e9)}`;
  const repoIds = [`${randomInt(1e9, 2e9)}`, `${randomInt(2e9, 3e9)}`];

  await addRepo(pool, [owner, "app", repoIds[0]]);
  await addRepo(pool, [owner, "web", repoIds[1]]);
  const person = await mintApiToken(pool, {
    name: `ci-token-test ${owner}`,
    scopes: ["admin"],
    createdBy: "ana",
    expiresAt: null,
  });
  const bearers = {
    stations: STATIONS,
    "shared-token": SHARED,
    person: person.token,
  };
  const post = async (url: string, bearer: string) =>
    server.inject({
      method: "POST",
      url,
      headers: { authorization: `Bearer ${bearer}`, "user-agent": owner },
    });
  const app = `${owner}/app`;
  const mint = async (asker: Asker, repo = app) => {
    const answer = await post(`/api/repos/${repo}/ci-token`, bearers[asker]);

    expect(answer.statusCode).toBe(201);

    return (JSON.parse(answer.payload) as { token: string }).token;
  };

  return {
    pool,
    app,
    web: `${owner}/web`,
    mint,
    writtenByAnOlderLoreApi: async () =>
      (
        await mintApiToken(pool, {
          name: `ci:${app}`,
          scopes: ["write"],
          createdBy: "ana",
          expiresAt: null,
          kind: "ci",
          githubRepoId: repoIds[0],
        })
      ).token,
    run: async (token, repo = app) =>
      (await post(`/api/repos/${repo}/ingest`, token)).statusCode,
    accepted: (...tokens) =>
      Promise.all(tokens.map((t) => isAccepted(pool, t))),
    hoursPass: async (hours) => {
      await pool.query(
        `UPDATE pipeline.api_tokens SET created_at = created_at - make_interval(hours => $1::int),
                last_used = last_used - make_interval(hours => $1::int)
          WHERE github_repo_id = ANY($2)`,
        [hours, repoIds],
      );
    },
    close: async () => {
      await pool.query(
        "DELETE FROM pipeline.api_tokens WHERE github_repo_id = ANY($1) OR token_hash = $2",
        [repoIds, hashToken(person.token)],
      );
      await pool.query("DELETE FROM lore.shared_token_uses WHERE caller = $1", [
        owner,
      ]);
      await pool.query("DELETE FROM lore.repos WHERE owner = $1", [owner]);
    },
  };
}

function serverOn(pool: Pool): Hapi.Server {
  const server = Hapi.server();

  registerBearerScope(server, () => pool);
  registerRepoGuard(server, { canOpen: async () => true });
  server.route(repoCiTokenRoute(() => pool, neverAsked));
  server.route({
    method: "POST",
    path: "/api/repos/{owner}/{repo}/ingest",
    options: bearerScope("write"),
    handler: () => ({ ok: true }),
  });

  return server;
}

async function neverAsked(): Promise<never> {
  throw new Error("GitHub is not asked for a repository whose id is recorded");
}

async function addRepo(pool: Pool, row: string[]): Promise<void> {
  await pool.query(
    `INSERT INTO lore.repos (owner, name, github_id, full_name, default_branch)
      VALUES ($1, $2, $3, $1 || '/' || $2, 'main')`,
    row,
  );
}

async function isAccepted(pool: Pool, token: string): Promise<boolean> {
  const { rows } = await pool.query<{ accepted: boolean }>(
    "SELECT revoked_at IS NULL AS accepted FROM pipeline.api_tokens WHERE token_hash = $1",
    [hashToken(token)],
  );

  return rows[0]?.accepted === true;
}

const STORES = [
  { store: "the double", ready: true, open: doublePool },
  { store: "Postgres", ready: pgReady, open: () => new Pool(TEST_DB.config) },
];
const saved: Record<string, string | undefined> = {};

describe.each(STORES)("a repository's CI tokens, on $store", (store) => {
  const pool = store.ready ? store.open() : null;
  let site: Site;

  beforeEach(async (context) => {
    if (!pool) {
      context.skip();

      return;
    }
    ENV_KEYS.forEach((key) => (saved[key] = process.env[key]));
    process.env.LORE_INGEST_TOKEN = SHARED;
    process.env.LORE_STATION_TOKEN = STATIONS;
    process.env.LORE_CI_IDENTITY_TOKENS = "false";
    delete process.env.GITHUB_HOST;
    site = await openSite(pool);
  });

  afterEach(async () => {
    vi.restoreAllMocks();

    if (!pool) {
      return;
    }
    await site.close();
    ENV_KEYS.forEach((key) => {
      delete process.env[key];

      if (saved[key] !== undefined) {
        process.env[key] = saved[key];
      }
    });
  });

  afterAll(async () => {
    await pool?.end();
  });

  describe("at the mint, on a token install", () => {
    it("a mint the stations ask for leaves every earlier token of the repository accepted", async () => {
      const handed = await site.mint("person");
      const first = await site.mint("stations");
      const second = await site.mint("stations");

      expect(await site.accepted(handed, first, second)).toEqual([
        true,
        true,
        true,
      ]);
    });

    it("a mint a person asks for revokes the earlier tokens people were handed and none the secret may hold", async () => {
      const handed = await site.mint("person");
      const forSecret = await site.mint("stations");
      const next = await site.mint("person");

      expect(await site.accepted(handed, forSecret, next)).toEqual([
        false,
        true,
        true,
      ]);
    });

    it("a mint with the shared install token revokes every earlier token as before, and lore-api warns that the stations need their own token", async () => {
      const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
      const handed = await site.mint("person");
      const forSecret = await site.mint("stations");
      const next = await site.mint("shared-token");

      expect({
        accepted: await site.accepted(handed, forSecret, next),
        warned: warned.mock.calls.map((call) => String(call[0])),
      }).toEqual({
        accepted: [false, false, true],
        warned: [expect.stringContaining("LORE_STATION_TOKEN")],
      });
    });

    it("a token minted with the shared install token may be what the secret holds, so a mint a person asks for leaves it accepted", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const shared = await site.mint("shared-token");
      const handed = await site.mint("person");

      expect(await site.accepted(shared, handed)).toEqual([true, true]);
    });
  });

  describe("a token written with the column left out, as a lore-api of the release before writes it", () => {
    it("still authenticates after a person asks for a token of their own", async () => {
      const inSecret = await site.writtenByAnOlderLoreApi();

      await site.hoursPass(24 * 30);
      const handed = await site.mint("person");

      expect({
        accepted: await site.accepted(inSecret, handed),
        runs: [await site.run(inSecret), await site.run(handed)],
      }).toEqual({ accepted: [true, true], runs: [200, 200] });
    });

    it("is revoked like any older token once the repository's CI has used its replacement", async () => {
      const inSecret = await site.writtenByAnOlderLoreApi();

      await site.hoursPass(24 * 30);
      const replacement = await site.mint("stations");
      const beforeItsUse = await site.accepted(inSecret, replacement);

      await site.run(replacement);

      expect({
        beforeItsUse,
        afterItsUse: await site.accepted(inSecret, replacement),
      }).toEqual({ beforeItsUse: [true, true], afterItsUse: [false, true] });
    });
  });

  describe("at the mint, on an identity install", () => {
    beforeEach(() => {
      process.env.LORE_CI_IDENTITY_TOKENS = "true";
    });

    it.each(["stations", "person", "shared-token"] as const)(
      "a mint %s asks for revokes every earlier token as before",
      async (asker) => {
        const first = await site.mint(asker);
        const second = await site.mint(asker);

        expect(await site.accepted(first, second)).toEqual([false, true]);
      },
    );
  });

  describe("when a token the secret may hold authenticates a request", () => {
    it("revokes the repository's tokens minted before it that are older than 24 hours and idle for 24 hours", async () => {
      const neverUsed = await site.mint("stations");
      const usedLongAgo = await site.mint("stations");
      const handed = await site.mint("person");

      await site.run(usedLongAgo);
      await site.hoursPass(25);
      const newer = await site.mint("stations");

      expect({
        authenticated: await site.run(newer),
        accepted: await site.accepted(neverUsed, usedLongAgo, handed, newer),
      }).toEqual({
        authenticated: 200,
        accepted: [false, false, false, true],
      });
    });

    it("refuses the next request of a token it revoked with 401", async () => {
      const older = await site.mint("stations");

      await site.hoursPass(25);
      const newer = await site.mint("stations");

      expect([await site.run(newer), await site.run(older)]).toEqual([
        200, 401,
      ]);
    });

    it("revokes none minted in the last 24 hours", async () => {
      const older = await site.mint("stations");

      await site.hoursPass(23);
      const newer = await site.mint("stations");

      await site.run(newer);

      expect(await site.accepted(older, newer)).toEqual([true, true]);
    });

    it("revokes none that authenticated in the last 24 hours, and revokes it once it has been idle for 24", async () => {
      const older = await site.mint("stations");

      await site.hoursPass(48);
      const newer = await site.mint("stations");

      await site.run(older);
      await site.hoursPass(23);
      await site.run(newer);
      const whileUsed = await site.accepted(older, newer);

      await site.hoursPass(2);
      await site.run(newer);

      expect({
        whileUsed,
        onceIdle: await site.accepted(older, newer),
      }).toEqual({ whileUsed: [true, true], onceIdle: [false, true] });
    });

    it("revokes none minted after it, however old and idle", async () => {
      const older = await site.mint("stations");
      const newer = await site.mint("stations");
      const newest = await site.mint("stations");

      await site.hoursPass(24 * 30);

      expect({
        authenticated: await site.run(newer),
        accepted: await site.accepted(older, newer, newest),
      }).toEqual({ authenticated: 200, accepted: [false, true, true] });
    });

    it("never revokes itself, however old it is and however often it is used", async () => {
      const only = await site.mint("stations");

      await site.hoursPass(24 * 30);
      const runs = [await site.run(only), await site.run(only)];

      await site.hoursPass(24 * 30);

      expect([...runs, await site.run(only)]).toEqual([200, 200, 200]);
    });

    it("revokes no token of another repository and no token that is not a CI token", async () => {
      const otherRepo = await site.mint("stations", site.web);
      const { rows } = await site.pool.query<{ github_id: string }>(
        "SELECT github_id FROM lore.repos WHERE full_name = $1",
        [site.app],
      );
      const service = await mintApiToken(site.pool, {
        name: "a service token that names the repository",
        scopes: ["read"],
        createdBy: "ana",
        expiresAt: null,
        githubRepoId: rows[0].github_id,
      });

      await site.hoursPass(72);
      const newer = await site.mint("stations");

      await site.run(newer);

      expect(await site.accepted(otherRepo, service.token, newer)).toEqual([
        true,
        true,
        true,
      ]);
    });
  });

  describe("when a token a person was handed authenticates a request", () => {
    it("revokes nothing", async () => {
      const forSecret = await site.mint("stations");

      await site.hoursPass(72);
      const handed = await site.mint("person");

      expect({
        authenticated: await site.run(handed),
        accepted: await site.accepted(forSecret, handed),
      }).toEqual({ authenticated: 200, accepted: [true, true] });
    });
  });

  describe("a replacement whose secret write went wrong", () => {
    it("a failed secret write followed by a run on the old token leaves both accepted", async () => {
      const inSecret = await site.mint("stations");

      await site.hoursPass(72);
      const neverStored = await site.mint("stations");

      await site.hoursPass(72);

      expect({
        authenticated: await site.run(inSecret),
        accepted: await site.accepted(inSecret, neverStored),
      }).toEqual({ authenticated: 200, accepted: [true, true] });
    });

    it("a write whose answer was lost followed by a run on the new token leaves the new one accepted and revokes the old one once it is a day old and a day idle", async () => {
      const old = await site.mint("stations");

      await site.hoursPass(1);
      await site.run(old);
      const stored = await site.mint("stations");
      const firstRun = await site.run(stored);
      const afterFirstRun = await site.accepted(old, stored);

      await site.hoursPass(25);

      expect({
        firstRun,
        afterFirstRun,
        nextRun: await site.run(stored),
        aDayLater: await site.accepted(old, stored),
      }).toEqual({
        firstRun: 200,
        afterFirstRun: [true, true],
        nextRun: 200,
        aDayLater: [false, true],
      });
    });

    it("two replacements that crossed: a run on the older of them revokes neither", async () => {
      const first = await site.mint("stations");
      const second = await site.mint("stations");

      await site.hoursPass(72);

      expect({
        authenticated: await site.run(first),
        accepted: await site.accepted(first, second),
      }).toEqual({ authenticated: 200, accepted: [true, true] });
    });
  });
});

describe.skipIf(!pgReady)("the lookup's revocation, on Postgres", () => {
  it("reads the repository's active CI tokens through the partial index of migration 0159", async () => {
    const pool = new Pool(TEST_DB.config);
    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL enable_seqscan = off");
      const { rows } = await client.query<{ "QUERY PLAN": string }>(
        `EXPLAIN ${REVOKE_SUPERSEDED}`,
        [randomUUID(), SUPERSEDED_AFTER_HOURS],
      );

      expect(rows.map((row) => row["QUERY PLAN"]).join("\n")).toContain(
        "api_tokens_repo_ci_active_idx",
      );
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await pool.end();
    }
  });
});
