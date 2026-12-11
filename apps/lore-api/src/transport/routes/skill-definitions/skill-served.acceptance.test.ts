import {
  generateKeyPairSync,
  sign as cryptoSign,
  type KeyObject,
} from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import {
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";
import { FLOOR_VISIT } from "../../../work/floor/floor-run.fixtures.js";

const FLOOR_URL = "http://floor.test";
const FLOOR_KEY = generateKeyPairSync("ed25519");
const FLOOR_JWK = {
  ...FLOOR_KEY.publicKey.export({ format: "jwk" }),
  kid: "floor-k1",
};
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const GATEWAY_OWN_TOKEN = "gateway-own-secret-token-value";
const TOKEN_ISSUED_SEC = 1_699_990_000;
const TOKEN_EXPIRES_SEC = 1_700_100_000;
const WIDGETS_ID = "7d3c2f5e-0000-4000-8000-000000000001";

interface StoredSkill {
  name: string;
  content: string;
  enabled: boolean;
  repo: string | null;
}

const SKILLS: StoredSkill[] = [
  {
    name: "team-conventions",
    content: "org conventions",
    enabled: true,
    repo: null,
  },
  { name: "tdd-start", content: "org tdd", enabled: true, repo: null },
  {
    name: "tdd-start",
    content: "widgets tdd",
    enabled: true,
    repo: "acme/widgets",
  },
  {
    name: "acme-review",
    content: "widgets review",
    enabled: true,
    repo: "acme/widgets",
  },
  { name: "hush", content: "org hush", enabled: true, repo: null },
  {
    name: "hush",
    content: "widgets hush",
    enabled: false,
    repo: "acme/widgets",
  },
];

const RUN_REPOS: Record<string, string> = {
  "run-widgets": "acme/widgets",
  "run-other": "acme/other",
};
const VISIT_RUNS: Record<string, string> = {
  "visit-widgets": "run-widgets",
  "visit-other": "run-other",
};

describe("GET /api/skill-definitions/{name} for a run's pod, the gateway itself and a person", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.FLOOR_API_URL = FLOOR_URL;
    process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
    process.env.LORE_GATEWAY_TOKEN = GATEWAY_OWN_TOKEN;
    process.env.LORE_INGEST_TOKEN = "ingest-secret-token-value";
    globalThis.fetch = floorFetch();
  });

  afterEach(() => {
    setPool(null as never);
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it("serves acme/widgets' pod its own acme-review and answers 404 to acme/other's pod, which no row names", async () => {
    const { call } = harness();

    expect({
      widgets: await contentOf(call, "acme-review", podToken("widgets")),
      other: (await call("acme-review", podToken("other"))).statusCode,
    }).toEqual({ widgets: "widgets review", other: 404 });
  });

  it("serves acme/widgets' pod its own tdd-start and acme/other's pod the organisation's", async () => {
    const { call } = harness();

    expect({
      widgets: await contentOf(call, "tdd-start", podToken("widgets")),
      other: await contentOf(call, "tdd-start", podToken("other")),
    }).toEqual({ widgets: "widgets tdd", other: "org tdd" });
  });

  it("serves acme/widgets' pod the organisation's hush while its own row of hush is disabled", async () => {
    const { call } = harness();

    expect(await contentOf(call, "hush", podToken("widgets"))).toBe("org hush");
  });

  it("serves the pod of acme/other the organisation's team-conventions, as it serves every pod", async () => {
    const { call } = harness();

    expect(await contentOf(call, "team-conventions", podToken("other"))).toBe(
      "org conventions",
    );
  });

  it("serves the gateway's own token and a read token the organisation's tdd-start, never acme/widgets' row, whatever repository the query names", async () => {
    const { call } = harness();
    const query = "?repo=acme/widgets";

    expect({
      gatewayItself: await contentOf(
        call,
        `tdd-start${query}`,
        GATEWAY_OWN_TOKEN,
      ),
      readToken: await contentOf(
        call,
        `tdd-start${query}`,
        process.env.LORE_INGEST_TOKEN as string,
      ),
    }).toEqual({ gatewayItself: "org tdd", readToken: "org tdd" });
  });

  it("refuses acme/other's pod with 403 when its query names acme/widgets, and answers acme/widgets' pod that names its own repository its own row", async () => {
    const { call } = harness();
    const query = "?repo=acme/widgets";

    expect({
      other: (await call(`tdd-start${query}`, podToken("other"))).statusCode,
      widgets: await contentOf(call, `tdd-start${query}`, podToken("widgets")),
    }).toEqual({ other: 403, widgets: "widgets tdd" });
  });

  it("refuses a request with no token, or with a token that is none, with 401", async () => {
    const { call } = harness();

    expect([
      (await call("tdd-start")).statusCode,
      (await call("tdd-start", "not-a-token")).statusCode,
    ]).toEqual([401, 401]);
  });

  it("refuses acme/widgets' pod with 401 and serves no skill when the floor cannot be reached to verify its token", async () => {
    const { call } = harness();
    const token = podToken("widgets");

    globalThis.fetch = (async () => {
      throw new Error("floor unreachable");
    }) as typeof fetch;

    expect((await call("tdd-start", token)).statusCode).toBe(401);
  });

  it("lists the organisation's skills alone with the gateway's own token while acme/widgets holds rows of its own", async () => {
    const { server } = harness();
    const listed = await server.inject({
      method: "GET",
      url: "/api/skill-definitions",
      headers: { authorization: `Bearer ${GATEWAY_OWN_TOKEN}` },
    });

    expect(
      (JSON.parse(listed.payload) as { skills: { name: string }[] }).skills.map(
        (skill) => skill.name,
      ),
    ).toEqual(["hush", "tdd-start", "team-conventions"]);
  });
});

async function contentOf(
  call: ReturnType<typeof harness>["call"],
  nameAndQuery: string,
  token: string,
): Promise<string | number> {
  const res = await call(nameAndQuery, token);

  return res.statusCode === 200
    ? (JSON.parse(res.payload) as { skill: { content: string } }).skill.content
    : res.statusCode;
}

function harness() {
  const pool = makePool();

  pool.query.mockImplementation(async (sql: string, params?: unknown[]) => ({
    rows: rowsFor(String(sql), params ?? []),
  }));
  setPool(pool as never);
  const server = buildServer(() => pool as never);

  return {
    server,
    call: (nameAndQuery: string, token?: string) =>
      server.inject({
        method: "GET",
        url: `/api/skill-definitions/${nameAndQuery}`,
        headers: token ? { authorization: `Bearer ${token}` } : {},
      }),
  };
}

function rowsFor(sql: string, params: unknown[]): unknown[] {
  if (sql.includes("lore.run_starts") && sql.includes("lore.repos")) {
    const repo = RUN_REPOS[String(params[0])];

    return repo ? [{ full_name: repo }] : [];
  }

  if (!sql.includes("lore.skill_definitions")) {
    return [];
  }
  const [name, repo] = params as [string?, string?];
  const mine = (skill: StoredSkill) =>
    skill.repo === null ||
    (sql.includes("lore.repos r") &&
      skill.repo.toLowerCase() === repo?.toLowerCase());
  const wanted = SKILLS.filter(
    (skill) =>
      (name === undefined || skill.name === name) &&
      mine(skill) &&
      (!sql.includes("s.enabled") || skill.enabled),
  );
  const orgOnly = !sql.includes("lore.repos r");

  return (orgOnly ? wanted.filter((skill) => skill.repo === null) : wanted)
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((skill) => ({
      name: skill.name,
      title: skill.name,
      description: "",
      model: null,
      content: skill.content,
      enabled: skill.enabled,
      project_id: skill.repo === null ? null : WIDGETS_ID,
    }));
}

function podToken(pod: "widgets" | "other"): string {
  return signToken(
    {
      sub: `visit-${pod}`,
      run: `run-${pod}`,
      repo: `github.com/acme/${pod}`,
      scope: "context:read context:write",
      exp: TOKEN_EXPIRES_SEC,
      iat: TOKEN_ISSUED_SEC,
      iss: FLOOR_URL,
      aud: "lore",
    },
    FLOOR_KEY.privateKey,
  );
}

function signToken(claims: Record<string, unknown>, key: KeyObject): string {
  const input = [{ alg: "EdDSA", typ: "JWT", kid: FLOOR_JWK.kid }, claims]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");

  return `${input}.${cryptoSign(null, Buffer.from(input), key).toString("base64url")}`;
}

function floorFetch(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const { pathname } = new URL(
      typeof input === "string" ? input : input.toString(),
    );
    const visitId = pathname.replace("/station-runs/", "");

    if (pathname === "/.well-known/jwks.json") {
      return jsonResponse({ keys: [FLOOR_JWK] });
    }

    return VISIT_RUNS[visitId]
      ? jsonResponse({
          ...FLOOR_VISIT,
          id: visitId,
          runId: VISIT_RUNS[visitId],
          nodeId: "implement",
          report: null,
          finishedAt: null,
          agentSettings: null,
          cost: null,
        })
      : jsonResponse({ error: "not found" }, 404);
  }) as typeof fetch;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
