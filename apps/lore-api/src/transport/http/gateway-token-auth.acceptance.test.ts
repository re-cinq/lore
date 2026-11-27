import {
  generateKeyPairSync,
  sign as cryptoSign,
  type KeyObject,
} from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { setMemoryPool } from "@re-cinq/lore-server-core/work/memory/memory.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { buildServer } from "../../app/build-server.js";
import { FLOOR_VISIT } from "../../work/floor/floor-run.fixtures.js";

const BASE_NOW_MS = Date.parse("2026-11-26T00:00:00.000Z");
const BASE_NOW_SEC = Math.floor(BASE_NOW_MS / 1000);
const FLOOR_URL = "http://floor.test";
const FLOOR_KEY = generateKeyPairSync("ed25519");
const ROGUE_KEY = generateKeyPairSync("ed25519");
const FLOOR_JWK = {
  ...FLOOR_KEY.publicKey.export({ format: "jwk" }),
  kid: "floor-k1",
};
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

type HttpMethod = "GET" | "POST";

interface VisitStateEntry {
  visitId: string;
  runId: string;
  state: "open" | "done" | "missing";
}

describe("gateway token verification, run repo binding, and context scopes in lore-api (FR-032, FR-033, FR-041, FR-042, SC-002)", () => {
  let clockOffsetMs = 0;

  beforeEach(() => {
    clockOffsetMs += 120_000;
    vi.useFakeTimers({
      now: BASE_NOW_MS + clockOffsetMs,
      toFake: ["Date"],
    });
    process.env.FLOOR_API_URL = FLOOR_URL;
    process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
    delete process.env.LORE_INGEST_TOKEN;
    delete process.env.OPENAI_API_KEY;
    delete process.env.UTOPIA_API_URL;
    delete process.env.LORE_WEBHOOK_URL;
  });

  afterEach(() => {
    setPool(null as never);
    setMemoryPool(null as never);
    vi.useRealTimers();
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("refuses invalid, mismatched, expired, or ended-visit gateway tokens with 401 and a fixed reason without logging the token", async () => {
    const visits: VisitStateEntry[] = [
      { visitId: "visit-1-open", runId: "run-acme", state: "open" },
      { visitId: "visit-1-done", runId: "run-acme", state: "done" },
      { visitId: "visit-1-missing", runId: "run-acme", state: "missing" },
    ];

    globalThis.fetch = createFloorFetch(visits, "available");
    const tokens = buildRefusalTokens(Math.floor(Date.now() / 1000));
    const harness = createLoreHarness();
    const spies = spyOnConsole();
    const checks = await runRefusalChecks(harness, tokens);

    globalThis.fetch = () => Promise.reject(new Error("floor unreachable"));
    const keysUnavailable = refusalSummary(
      await harness.call("GET", "/api/context?repo=acme/app", tokens.open),
    );
    const leaked = tokens.refused.filter((token) =>
      textContainsToken(spies.loggedText(), token),
    );

    expect({
      ...checks,
      keysUnavailable,
      leakedCount: leaked.length,
    }).toEqual({
      openStatus: 200,
      badSignature: { statusCode: 401, reason: "signature", hasError: true },
      badIssuer: { statusCode: 401, reason: "issuer", hasError: true },
      badAudience: { statusCode: 401, reason: "audience", hasError: true },
      expired: { statusCode: 401, reason: "expired", hasError: true },
      emptyScope: { statusCode: 401, reason: "claims", hasError: true },
      doneVisit: { statusCode: 401, reason: "visit_ended", hasError: true },
      missingVisit: { statusCode: 401, reason: "visit_ended", hasError: true },
      keysUnavailable: {
        statusCode: 401,
        reason: "keys_unavailable",
        hasError: true,
      },
      leakedCount: 0,
    });
  });

  it("refuses a gateway token with 401 claims when claims.repo does not match the lowercase host/owner/name recorded for claims.run", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const visits: VisitStateEntry[] = [
      { visitId: "visit-2-match", runId: "run-acme", state: "open" },
      { visitId: "visit-2-wrong-repo", runId: "run-acme", state: "open" },
      { visitId: "visit-2-uppercase", runId: "run-acme", state: "open" },
      { visitId: "visit-2-unknown-run", runId: "run-unknown", state: "open" },
    ];

    globalThis.fetch = createFloorFetch(visits, "available");
    const harness = createLoreHarness();

    const matchingToken = signToken(
      baseClaims({
        sub: "visit-2-match",
        run: "run-acme",
        repo: "github.com/acme/app",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    );
    const wrongRepoToken = signToken(
      baseClaims({
        sub: "visit-2-wrong-repo",
        run: "run-acme",
        repo: "github.com/other/secret",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    );
    const uppercaseRepoToken = signToken(
      baseClaims({
        sub: "visit-2-uppercase",
        run: "run-acme",
        repo: "github.com/Acme/App",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    );
    const unknownRunToken = signToken(
      baseClaims({
        sub: "visit-2-unknown-run",
        run: "run-unknown",
        repo: "github.com/acme/app",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    );

    const matching = await harness.call(
      "GET",
      "/api/context?repo=acme/app",
      matchingToken,
    );
    const wrongRepo = refusalSummary(
      await harness.call(
        "GET",
        "/api/context?repo=other/secret",
        wrongRepoToken,
      ),
    );
    const uppercaseRepo = refusalSummary(
      await harness.call(
        "GET",
        "/api/context?repo=acme/app",
        uppercaseRepoToken,
      ),
    );
    const unknownRun = refusalSummary(
      await harness.call("GET", "/api/context?repo=acme/app", unknownRunToken),
    );

    expect({
      matchingStatus: matching.statusCode,
      wrongRepo,
      uppercaseRepo,
      unknownRun,
    }).toEqual({
      matchingStatus: 200,
      wrongRepo: { statusCode: 401, reason: "claims", hasError: true },
      uppercaseRepo: { statusCode: 401, reason: "claims", hasError: true },
      unknownRun: { statusCode: 401, reason: "claims", hasError: true },
    });
  });

  it("recognizes only context:read and context:write on a gateway token and ignores extra scopes such as admin or write", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const visits: VisitStateEntry[] = [
      { visitId: "visit-3-read", runId: "run-acme", state: "open" },
      { visitId: "visit-3-write", runId: "run-acme", state: "open" },
      { visitId: "visit-3-extra-only", runId: "run-acme", state: "open" },
    ];

    globalThis.fetch = createFloorFetch(visits, "available");
    const harness = createLoreHarness();

    const readPlusExtraToken = signToken(
      baseClaims({
        sub: "visit-3-read",
        scope: "context:read admin write task webhook",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    );
    const writePlusExtraToken = signToken(
      baseClaims({
        sub: "visit-3-write",
        scope: "context:read context:write admin task",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    );
    const extraOnlyToken = signToken(
      baseClaims({
        sub: "visit-3-extra-only",
        scope: "admin write read task",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    );

    const readCalls = {
      contextGet: (
        await harness.call(
          "GET",
          "/api/context?repo=acme/app",
          readPlusExtraToken,
        )
      ).statusCode,
      graphGet: (
        await harness.call(
          "GET",
          "/api/graph?entity=auth&repo=acme/app",
          readPlusExtraToken,
        )
      ).statusCode,
      memoryWrite: (
        await harness.call("POST", "/api/memory", readPlusExtraToken, {
          action: "write",
          key: "k1",
          value: "v1",
          repo: "acme/app",
        })
      ).statusCode,
      episodeWrite: (
        await harness.call("POST", "/api/episode", readPlusExtraToken, {
          content: "obs",
          ref: "acme/app#42",
        })
      ).statusCode,
      tokensGet: (await harness.call("GET", "/api/tokens", readPlusExtraToken))
        .statusCode,
      reposGet: (await harness.call("GET", "/api/repos", readPlusExtraToken))
        .statusCode,
      repoRecordGet: (
        await harness.call("GET", "/api/repos/acme/app", readPlusExtraToken)
      ).statusCode,
    };

    const writeCalls = {
      memoryWrite: (
        await harness.call("POST", "/api/memory", writePlusExtraToken, {
          action: "write",
          key: "k1",
          value: "v1",
          repo: "acme/app",
        })
      ).statusCode,
      episodeWrite: (
        await harness.call("POST", "/api/episode", writePlusExtraToken, {
          content: "obs",
          ref: "acme/app#42",
        })
      ).statusCode,
      tokensGet: (await harness.call("GET", "/api/tokens", writePlusExtraToken))
        .statusCode,
      onboardPost: (
        await harness.call("POST", "/api/onboard", writePlusExtraToken, {
          repo: "acme/app",
          branch: "main",
        })
      ).statusCode,
      repoRecordGet: (
        await harness.call("GET", "/api/repos/acme/app", writePlusExtraToken)
      ).statusCode,
    };

    const extraOnlyCalls = {
      contextGet: (
        await harness.call("GET", "/api/context?repo=acme/app", extraOnlyToken)
      ).statusCode,
      memoryWrite: (
        await harness.call("POST", "/api/memory", extraOnlyToken, {
          action: "write",
          key: "k1",
          value: "v1",
          repo: "acme/app",
        })
      ).statusCode,
    };

    expect({ readCalls, writeCalls, extraOnlyCalls }).toEqual({
      readCalls: {
        contextGet: 200,
        graphGet: 200,
        memoryWrite: 403,
        episodeWrite: 403,
        tokensGet: 403,
        reposGet: 403,
        repoRecordGet: 403,
      },
      writeCalls: {
        memoryWrite: 200,
        episodeWrite: 200,
        tokensGet: 403,
        onboardPost: 403,
        repoRecordGet: 403,
      },
      extraOnlyCalls: {
        contextGet: 403,
        memoryWrite: 403,
      },
    });
  });

  it("allows a running visit token to read and write context for its own repository and refuses another repository or omitted repository with 403", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const visits: VisitStateEntry[] = [
      { visitId: "visit-4-acme", runId: "run-acme", state: "open" },
    ];

    globalThis.fetch = createFloorFetch(visits, "available");
    const harness = createLoreHarness();
    const token = signToken(
      baseClaims({
        sub: "visit-4-acme",
        run: "run-acme",
        repo: "github.com/acme/app",
        scope: "context:read context:write",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    );

    const ownRepo = {
      contextGet: (
        await harness.call("GET", "/api/context?repo=acme/app", token)
      ).statusCode,
      searchContextGet: (
        await harness.call(
          "GET",
          "/api/search-context?query=auth&repo=acme/app&backend=lore",
          token,
        )
      ).statusCode,
      graphGet: (
        await harness.call("GET", "/api/graph?entity=auth&repo=acme/app", token)
      ).statusCode,
      memoryWrite: (
        await harness.call("POST", "/api/memory", token, {
          action: "write",
          key: "k1",
          value: "v1",
          repo: "acme/app",
        })
      ).statusCode,
      episodeWrite: (
        await harness.call("POST", "/api/episode", token, {
          content: "obs",
          ref: "acme/app#42",
        })
      ).statusCode,
    };

    const sqlCountBeforeDenied = harness.sqlCalls.length;

    const otherRepo = {
      contextGet: (
        await harness.call("GET", "/api/context?repo=other/secret", token)
      ).statusCode,
      contextPost: (
        await harness.call("POST", "/api/context", token, {
          query: "auth",
          repo: "other/secret",
        })
      ).statusCode,
      searchContextGet: (
        await harness.call(
          "GET",
          "/api/search-context?query=auth&repo=other/secret&backend=lore",
          token,
        )
      ).statusCode,
      graphGet: (
        await harness.call(
          "GET",
          "/api/graph?entity=auth&repo=other/secret",
          token,
        )
      ).statusCode,
      memoryWrite: (
        await harness.call("POST", "/api/memory", token, {
          action: "write",
          key: "k2",
          value: "v2",
          repo: "other/secret",
        })
      ).statusCode,
      episodeWrite: (
        await harness.call("POST", "/api/episode", token, {
          content: "obs",
          ref: "other/secret#9",
        })
      ).statusCode,
    };

    const omittedRepo = {
      contextGet: (await harness.call("GET", "/api/context?query=auth", token))
        .statusCode,
      searchContextGet: (
        await harness.call(
          "GET",
          "/api/search-context?query=auth&backend=lore",
          token,
        )
      ).statusCode,
      graphGet: (await harness.call("GET", "/api/graph?entity=auth", token))
        .statusCode,
      memoryWrite: (
        await harness.call("POST", "/api/memory", token, {
          action: "write",
          key: "k3",
          value: "v3",
        })
      ).statusCode,
      episodeWrite: (
        await harness.call("POST", "/api/episode", token, {
          content: "obs",
        })
      ).statusCode,
    };

    const deniedWrites = harness.sqlCalls
      .slice(sqlCountBeforeDenied)
      .filter(
        (sql) =>
          /\b(INSERT|UPDATE|DELETE)\b/i.test(sql) &&
          !sql.includes("pipeline.api_tokens"),
      );

    expect({ ownRepo, otherRepo, omittedRepo, deniedWrites }).toEqual({
      ownRepo: {
        contextGet: 200,
        searchContextGet: 200,
        graphGet: 200,
        memoryWrite: 200,
        episodeWrite: 200,
      },
      otherRepo: {
        contextGet: 403,
        contextPost: 403,
        searchContextGet: 403,
        graphGet: 403,
        memoryWrite: 403,
        episodeWrite: 403,
      },
      omittedRepo: {
        contextGet: 403,
        searchContextGet: 403,
        graphGet: 403,
        memoryWrite: 403,
        episodeWrite: 403,
      },
      deniedWrites: [],
    });
  });

  it("refuses a gateway token for one repository the lore search passages of another repository in the same corpus (SC-002)", async () => {
    const nowSec = Math.floor(Date.now() / 1000);

    globalThis.fetch = createFloorFetch(
      [{ visitId: "visit-5-acme", runId: "run-acme", state: "open" }],
      "available",
    );
    const harness = createLoreHarness([TEAM_CHUNKS_BY_SCOPE]);
    const token = signToken(
      baseClaims({
        sub: "visit-5-acme",
        scope: "context:read",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    );

    const answer = await harness.call(
      "GET",
      "/api/search-context?query=auth&repo=acme/app&team=platform&backend=lore",
      token,
    );
    const body = JSON.parse(answer.payload) as {
      results?: Array<{ content: string }>;
    };
    const contents = (body.results ?? []).map((result) => result.content);

    expect({
      statusCode: answer.statusCode,
      leaked: contents.filter((content) => content.includes("other/secret")),
      ownSeen: contents.some((content) => content.includes("acme/app")),
    }).toEqual({ statusCode: 200, leaked: [], ownSeen: true });
  });

  it("refuses a gateway token and writes nothing when the lookup of its run's repository errors", async () => {
    const nowSec = Math.floor(Date.now() / 1000);

    globalThis.fetch = createFloorFetch(
      [{ visitId: "visit-6-acme", runId: "run-acme", state: "open" }],
      "available",
    );
    const harness = createLoreHarness([
      {
        matches: (sql) =>
          sql.includes("pipeline.assembly_runs") ||
          sql.includes("lore.run_starts"),
        rows: () => {
          throw new Error("database unavailable");
        },
      },
    ]);
    const token = signToken(
      baseClaims({
        sub: "visit-6-acme",
        run: "run-acme",
        scope: "context:read context:write",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    );

    vi.spyOn(console, "error").mockImplementation(() => {});
    const read = await harness.call("GET", "/api/context?repo=acme/app", token);
    const write = await harness.call("POST", "/api/memory", token, {
      action: "write",
      key: "k6",
      value: "v6",
      repo: "acme/app",
    });
    const writes = harness.sqlCalls.filter((sql) =>
      /\b(INSERT|UPDATE|DELETE)\b/i.test(sql),
    );

    expect({
      readAllowed: read.statusCode < 400,
      writeAllowed: write.statusCode < 400,
      writes,
    }).toEqual({ readAllowed: false, writeAllowed: false, writes: [] });
  });

  it("refuses a gateway token deleting or listing memory of another repository with 403 and writes nothing", async () => {
    const nowSec = Math.floor(Date.now() / 1000);

    globalThis.fetch = createFloorFetch(
      [{ visitId: "visit-7-acme", runId: "run-acme", state: "open" }],
      "available",
    );
    const harness = createLoreHarness();
    const token = signToken(
      baseClaims({
        sub: "visit-7-acme",
        scope: "context:read context:write",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    );

    await harness.call("GET", "/api/context?repo=acme/app", token);
    const before = harness.sqlCalls.length;
    const statuses = {
      deleteOther: (
        await harness.call("POST", "/api/memory", token, {
          action: "delete",
          key: "k1",
          repo: "other/secret",
        })
      ).statusCode,
      deleteOmitted: (
        await harness.call("POST", "/api/memory", token, {
          action: "delete",
          key: "k1",
        })
      ).statusCode,
      listOther: (
        await harness.call("POST", "/api/memory", token, {
          action: "list",
          repo: "other/secret",
        })
      ).statusCode,
      readOther: (
        await harness.call("POST", "/api/memory", token, {
          action: "read",
          key: "k1",
          repo: "other/secret",
        })
      ).statusCode,
    };
    const memorySql = harness.sqlCalls
      .slice(before)
      .filter((sql) => sql.includes("memory."));

    expect({ statuses, memorySql }).toEqual({
      statuses: {
        deleteOther: 403,
        deleteOmitted: 403,
        listOther: 403,
        readOther: 403,
      },
      memorySql: [],
    });
  });

  it("refuses a gateway token reading or deleting by key a memory another repository's agent wrote, even when the request names its own repository (SC-002)", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const unscopedDeletes: unknown[][] = [];

    globalThis.fetch = createFloorFetch(
      [{ visitId: "visit-8-acme", runId: "run-acme", state: "open" }],
      "available",
    );
    const scopedToOwnRepo = (params: unknown[] | undefined) =>
      (params ?? []).some(
        (value) => String(value).toLowerCase() === "acme/app",
      );
    const harness = createLoreHarness([
      {
        matches: (sql) =>
          sql.includes("FROM memory.memories") &&
          sql.includes("agent_id = $1 AND key = $2"),
        rows: (params) =>
          scopedToOwnRepo(params)
            ? []
            : [
                {
                  key: "deploy-secret",
                  value: "other/secret private memory",
                  version: 1,
                  repo: "other/secret",
                  created_at: "2026-11-26T00:00:00.000Z",
                },
              ],
      },
      {
        matches: (sql) => sql.includes("UPDATE memory.memories"),
        rows: (params) => {
          if (!scopedToOwnRepo(params)) {
            unscopedDeletes.push(params ?? []);
          }

          return [];
        },
      },
    ]);
    const token = signToken(
      baseClaims({
        sub: "visit-8-acme",
        scope: "context:read context:write",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    );

    const read = await harness.call("POST", "/api/memory", token, {
      action: "read",
      key: "deploy-secret",
      agent_id: "agent-of-other-secret",
      repo: "acme/app",
    });

    await harness.call("POST", "/api/memory", token, {
      action: "delete",
      key: "deploy-secret",
      agent_id: "agent-of-other-secret",
      repo: "acme/app",
    });

    expect({
      readLeaked: read.payload.includes("other/secret private memory"),
      unscopedDeletes,
    }).toEqual({ readLeaked: false, unscopedDeletes: [] });
  });

  it("refuses a bearer shaped like an EdDSA token whose claims and signature are not decodable with 401 and a fixed reason", async () => {
    globalThis.fetch = createFloorFetch([], "available");
    const harness = createLoreHarness();
    const header = base64urlJson({ alg: "EdDSA", typ: "JWT", kid: "floor-k1" });
    const garbage = `${header}.not-json-at-all.@@@`;
    const noKid = `${base64urlJson({ alg: "EdDSA" })}.${base64urlJson({ sub: 1 })}.AAAA`;

    const answers = [
      refusalSummary(
        await harness.call("GET", "/api/context?repo=acme/app", garbage),
      ),
      refusalSummary(
        await harness.call("GET", "/api/context?repo=acme/app", noKid),
      ),
    ];

    expect(
      answers.map((answer) => ({
        statusCode: answer.statusCode,
        fixedReason: GATEWAY_REASONS.includes(answer.reason ?? ""),
      })),
    ).toEqual([
      { statusCode: 401, fixedReason: true },
      { statusCode: 401, fixedReason: true },
    ]);
  });

  it("keeps accepting a visit gateway token for a person-started run after its starter signs out", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const visits: VisitStateEntry[] = [
      { visitId: "visit-after-logout", runId: "run-acme", state: "open" },
    ];

    globalThis.fetch = createFloorFetch(visits, "available");
    const harness = createLoreHarness(starterSessionHandlers());
    const visitToken = signToken(
      baseClaims({
        sub: "visit-after-logout",
        run: "run-acme",
        repo: "github.com/acme/app",
        scope: "context:read context:write",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    );

    const beforeLogout = await harness.call(
      "GET",
      "/api/auth/me",
      STARTER_SESSION_TOKEN,
    );
    const logout = await harness.call(
      "POST",
      "/api/auth/logout",
      STARTER_SESSION_TOKEN,
    );
    const afterLogout = await harness.call(
      "GET",
      "/api/auth/me",
      STARTER_SESSION_TOKEN,
    );
    const contextGet = await harness.call(
      "GET",
      "/api/context?repo=acme/app",
      visitToken,
    );
    const memoryWrite = await harness.call("POST", "/api/memory", visitToken, {
      action: "write",
      key: "after-logout",
      value: "still-running",
      repo: "acme/app",
    });

    expect({
      beforeLogout: beforeLogout.statusCode,
      logout: logout.statusCode,
      afterLogout: afterLogout.statusCode,
      contextGet: contextGet.statusCode,
      memoryWrite: memoryWrite.statusCode,
    }).toEqual({
      beforeLogout: 200,
      logout: 200,
      afterLogout: 401,
      contextGet: 200,
      memoryWrite: 200,
    });
  });
});

const GATEWAY_REASONS = [
  "signature",
  "issuer",
  "audience",
  "expired",
  "claims",
  "visit_ended",
  "keys_unavailable",
];

type QueryHandler = {
  matches: (sql: string) => boolean;
  rows: (params: unknown[] | undefined) => unknown[];
};

const STARTER_SESSION_TOKEN = "starter-session-token";
const STARTER_SESSION_HASH =
  "c3a660c2b5a5b40169adb8e25f0c4f25f63a67695a37ad3aad5640a2911f1df9";
const STARTER_SESSION_TIME = new Date(BASE_NOW_MS + 60 * 60_000);
const STARTER_SESSION_ROW = {
  id: "sess-starter-1001",
  scopes: ["read", "write", "task"],
  kind: "user",
  login: "alice",
  displayName: "Alice",
  avatarUrl: null,
  repos: ["acme/app"],
  github_repo_ids: [],
  github_id: "1001",
  githubRepoId: null,
  membership_checked_at: STARTER_SESSION_TIME,
  reposRefreshedAt: STARTER_SESSION_TIME,
  encryptedTokens: "sealed-session-pair",
  startedAt: STARTER_SESSION_TIME,
  expiresAt: null,
};

function starterSessionHandlers(): QueryHandler[] {
  const state = { active: true };

  return [
    {
      matches: (sql) =>
        sql.includes("UPDATE pipeline.api_tokens SET revoked_at"),
      rows: (params) => {
        if (String(params?.[0] ?? "") === STARTER_SESSION_HASH) {
          state.active = false;
        }

        return [];
      },
    },
    {
      matches: (sql) =>
        sql.includes("UPDATE pipeline.api_tokens SET last_used"),
      rows: (params) =>
        state.active && String(params?.[0] ?? "") === STARTER_SESSION_HASH
          ? [STARTER_SESSION_ROW]
          : [],
    },
  ];
}

const TEAM_CHUNKS = [
  { repo: "acme/app", content: "acme/app auth chunk" },
  { repo: "other/secret", content: "other/secret auth chunk" },
];

const TEAM_CHUNKS_BY_SCOPE: QueryHandler = {
  matches: (sql) => sql.includes(".chunks") && sql.includes("search_tsv"),
  rows: (params) => {
    const scope = (params ?? [])
      .slice(2)
      .find(
        (value) =>
          Array.isArray(value) ||
          (typeof value === "string" && value.includes("/")),
      );
    const allowed = (chunkRepo: string) =>
      scope === undefined ||
      (Array.isArray(scope)
        ? scope.includes(chunkRepo)
        : String(scope).toLowerCase() === chunkRepo);

    return TEAM_CHUNKS.filter((chunk) => allowed(chunk.repo)).map(
      (chunk, index) => ({
        id: `chunk-${index}`,
        content: chunk.content,
        metadata: { file_path: "README.md", repo: chunk.repo },
        rrf_score: 1,
        repo: chunk.repo,
      }),
    );
  },
};

function buildRefusalTokens(nowSec: number) {
  const issued = {
    open: signToken(
      baseClaims({ sub: "visit-1-open", exp: nowSec + 600 }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    ),
    badSig: signToken(
      baseClaims({ sub: "visit-1-open", exp: nowSec + 600 }),
      ROGUE_KEY.privateKey,
      FLOOR_JWK.kid,
    ),
    badIssuer: signToken(
      baseClaims({
        sub: "visit-1-open",
        iss: "http://other-floor.test",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    ),
    badAudience: signToken(
      baseClaims({
        sub: "visit-1-open",
        aud: "other-server",
        exp: nowSec + 600,
      }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    ),
    expired: signToken(
      baseClaims({ sub: "visit-1-open", exp: nowSec - 31 }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    ),
    emptyScope: signToken(
      baseClaims({ sub: "visit-1-open", scope: "   ", exp: nowSec + 600 }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    ),
    doneVisit: signToken(
      baseClaims({ sub: "visit-1-done", exp: nowSec + 600 }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    ),
    missingVisit: signToken(
      baseClaims({ sub: "visit-1-missing", exp: nowSec + 600 }),
      FLOOR_KEY.privateKey,
      FLOOR_JWK.kid,
    ),
  };

  return {
    ...issued,
    refused: [
      issued.badSig,
      issued.badIssuer,
      issued.badAudience,
      issued.expired,
      issued.emptyScope,
      issued.doneVisit,
      issued.missingVisit,
    ],
  };
}

function spyOnConsole() {
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

  return {
    loggedText: () => collectLogText(logSpy, warnSpy, errorSpy),
  };
}

async function runRefusalChecks(
  harness: ReturnType<typeof createLoreHarness>,
  tokens: ReturnType<typeof buildRefusalTokens>,
) {
  const openAnswer = await harness.call(
    "GET",
    "/api/context?repo=acme/app",
    tokens.open,
  );

  return {
    openStatus: openAnswer.statusCode,
    badSignature: refusalSummary(
      await harness.call("GET", "/api/context?repo=acme/app", tokens.badSig),
    ),
    badIssuer: refusalSummary(
      await harness.call("GET", "/api/context?repo=acme/app", tokens.badIssuer),
    ),
    badAudience: refusalSummary(
      await harness.call(
        "GET",
        "/api/context?repo=acme/app",
        tokens.badAudience,
      ),
    ),
    expired: refusalSummary(
      await harness.call("GET", "/api/context?repo=acme/app", tokens.expired),
    ),
    emptyScope: refusalSummary(
      await harness.call(
        "GET",
        "/api/context?repo=acme/app",
        tokens.emptyScope,
      ),
    ),
    doneVisit: refusalSummary(
      await harness.call("GET", "/api/context?repo=acme/app", tokens.doneVisit),
    ),
    missingVisit: refusalSummary(
      await harness.call(
        "GET",
        "/api/context?repo=acme/app",
        tokens.missingVisit,
      ),
    ),
  };
}

function baseClaims(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    sub: "visit-1",
    run: "run-acme",
    repo: "github.com/acme/app",
    scope: "context:read",
    exp: BASE_NOW_SEC + 600,
    iat: BASE_NOW_SEC,
    iss: FLOOR_URL,
    aud: "lore",
    ...overrides,
  };
}

function signToken(
  claims: Record<string, unknown>,
  privateKey: KeyObject,
  kid: string,
): string {
  const header = base64urlJson({ alg: "EdDSA", typ: "JWT", kid });
  const payload = base64urlJson(claims);
  const input = `${header}.${payload}`;
  const signature = cryptoSign(null, Buffer.from(input), privateKey).toString(
    "base64url",
  );

  return `${input}.${signature}`;
}

function base64urlJson(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function refusalSummary(response: { statusCode: number; payload: string }): {
  statusCode: number;
  reason: string | undefined;
  hasError: boolean;
} {
  const body = JSON.parse(response.payload) as Record<string, unknown>;

  return {
    statusCode: response.statusCode,
    reason: typeof body.reason === "string" ? body.reason : undefined,
    hasError: typeof body.error === "string" && body.error.length > 0,
  };
}

function collectLogText(
  ...spies: Array<{ mock: { calls: unknown[][] } }>
): string {
  return spies
    .flatMap((spy) => spy.mock.calls.flat())
    .map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg)))
    .join("\n");
}

function textContainsToken(text: string, token: string): boolean {
  const signature = token.split(".")[2];

  if (text.includes(token)) {
    return true;
  }

  return Boolean(signature) && text.includes(signature);
}

function createFloorFetch(
  visits: VisitStateEntry[],
  jwksState: "available" | "unavailable",
): typeof fetch {
  const byVisitId = new Map(visits.map((entry) => [entry.visitId, entry]));

  return (async (input: RequestInfo | URL) => {
    const parsed = new URL(
      typeof input === "string" ? input : input.toString(),
    );

    enforceTrue(
      parsed.origin === FLOOR_URL,
      Error,
      `unexpected fetch origin ${parsed.origin}`,
    );

    if (parsed.pathname === "/.well-known/jwks.json") {
      return jwksResponse(jwksState);
    }

    const match = /^\/station-runs\/([^/]+)$/.exec(parsed.pathname);

    if (match) {
      return visitResponse(byVisitId.get(match[1]));
    }

    return jsonResponse({ error: "not found" }, 404);
  }) as typeof fetch;
}

function jwksResponse(jwksState: "available" | "unavailable"): Response {
  return jwksState === "available"
    ? jsonResponse({ keys: [FLOOR_JWK] })
    : jsonResponse({ error: "jwks unavailable" }, 503);
}

function visitResponse(entry: VisitStateEntry | undefined): Response {
  if (!entry || entry.state === "missing") {
    return jsonResponse({ error: "not found" }, 404);
  }

  return jsonResponse({
    ...FLOOR_VISIT,
    id: entry.visitId,
    runId: entry.runId,
    nodeId: "implement",
    report: entry.state === "done" ? { outcome: "success" } : null,
    finishedAt: entry.state === "done" ? "2026-11-26T00:01:00.000Z" : null,
    agentSettings: null,
    cost: null,
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createLoreHarness(extraHandlers: readonly QueryHandler[] = []) {
  const pool = makePool();
  const sqlCalls: string[] = [];

  pool.query.mockImplementation((rawSql: string, params?: unknown[]) => {
    const sql = String(rawSql);

    sqlCalls.push(sql);

    return Promise.resolve({
      rows: queryRowsFor(sql, params, extraHandlers),
    });
  });
  Object.assign(pool, {
    connect: async () => ({
      query: pool.query,
      release: () => undefined,
    }),
  });
  setPool(pool as never);
  setMemoryPool(pool as never);

  const server = buildServer(() => pool as never);

  return {
    server,
    sqlCalls,
    call: (method: HttpMethod, url: string, token: string, payload?: object) =>
      server.inject({
        method,
        url,
        payload,
        headers: { authorization: `Bearer ${token}` },
      }),
  };
}

const QUERY_HANDLERS: ReadonlyArray<{
  matches: (sql: string) => boolean;
  rows: (params: unknown[] | undefined) => unknown[];
}> = [
  {
    matches: (sql) =>
      sql.includes("lore.run_starts") && sql.includes("lore.repos"),
    rows: (params) =>
      runIdInParams(params) === "run-acme"
        ? [{ full_name: "acme/app", github_repo_id: "42", run_id: "run-acme" }]
        : [],
  },
  {
    matches: (sql) => sql.includes("lore.run_starts"),
    rows: (params) =>
      runIdInParams(params) === "run-acme"
        ? [
            {
              run_id: "run-acme",
              start_kind: "person",
              actor_github_id: "1001",
              github_repo_id: "42",
            },
          ]
        : [],
  },
  {
    matches: (sql) => sql.includes("FROM lore.repos"),
    rows: (params) => repoRowsFor(params),
  },
  {
    matches: (sql) => sql.includes("information_schema.schemata"),
    rows: () => [{ schema_name: "platform" }],
  },
  {
    matches: (sql) => sql.includes("FROM platform.chunks"),
    rows: () => [
      {
        content: "acme/app context chunk",
        content_type: "doc",
        file_path: "README.md",
      },
    ],
  },
  {
    matches: (sql) => sql.includes("INSERT INTO memory.memories"),
    rows: () => [{ id: "mem-1", created_at: "2026-11-26T00:00:00.000Z" }],
  },
  {
    matches: (sql) => sql.includes("SELECT created_at FROM memory.memories"),
    rows: () => [{ created_at: "2026-11-26T00:00:00.000Z" }],
  },
  {
    matches: (sql) => sql.includes("INSERT INTO memory.episodes"),
    rows: () => [{ id: "ep-1", created_at: "2026-11-26T00:00:00.000Z" }],
  },
];

function queryRowsFor(
  sql: string,
  params: unknown[] | undefined,
  extraHandlers: readonly QueryHandler[] = [],
): unknown[] {
  const matched = [...extraHandlers, ...QUERY_HANDLERS].find((handler) =>
    handler.matches(sql),
  );

  return matched ? matched.rows(params) : [];
}

function runIdInParams(params: unknown[] | undefined): string {
  return String(params?.[0] ?? "");
}

const ACME_REPO_ROW = {
  id: "r-acme",
  owner: "acme",
  name: "app",
  full_name: "acme/app",
  team: "platform",
  github_id: "42",
  onboarded_at: new Date("2026-11-18T00:00:00Z"),
  last_ingested_at: "2026-11-18T00:00:00Z",
  onboarding_pr_url: null,
  onboarding_pr_merged: false,
  settings: {},
  outcome_stats: null,
};

const SECRET_REPO_ROW = {
  ...ACME_REPO_ROW,
  id: "r-secret",
  owner: "other",
  name: "secret",
  full_name: "other/secret",
  github_id: "99",
};

const REPO_ROWS_BY_KEY: Readonly<Record<string, unknown[] | undefined>> = {
  "42": [ACME_REPO_ROW],
  "acme/app": [ACME_REPO_ROW],
  "99": [SECRET_REPO_ROW],
  "other/secret": [SECRET_REPO_ROW],
};

function repoRowsFor(params: unknown[] | undefined): unknown[] {
  const key = String(params?.[0] ?? "").toLowerCase();

  return REPO_ROWS_BY_KEY[key] ?? [];
}
