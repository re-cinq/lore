import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  servedPersonServer,
  useServedPersonEnv,
  type Caller,
} from "../../http/served-person.fixtures.js";
import { workflowUpdateRoute } from "./workflow-update.js";

const URL = "/api/repos/acme/app/workflow-update";
const ORIGINAL_FETCH = globalThis.fetch;

interface Seed {
  eventInsertFails?: boolean;
  merged?: boolean;
  mirrorOf?: string;
  suspended?: boolean;
}

interface Recorded {
  sql: string;
  params: unknown[];
}

function world(seed: Seed = {}) {
  const served = servedPersonServer([workflowUpdateRoute(() => served.pool)]);
  const session = served.pool.query.bind(served.pool) as (
    sql: string,
  ) => Promise<{ rows: object[] }>;
  const statements: Recorded[] = [];
  const outbound: string[] = [];

  served.pool.query = (async (sql: string, params: unknown[] = []) => {
    statements.push({ sql: String(sql), params });

    return String(sql).includes("pipeline.api_tokens") ||
      String(sql).includes("pipeline.user_session_tokens")
      ? session(sql)
      : { rows: rowsFor(String(sql), seed) };
  }) as never;
  const onOneConnection: string[] = [];

  Object.assign(served.pool, {
    connect: async () => ({
      query: async (sql: string, params?: unknown[]) => {
        const table = /INSERT INTO (\S+)/.exec(String(sql))?.[1];

        onOneConnection.push(table ? `insert ${table}` : String(sql));
        enforceTrue(
          !(seed.eventInsertFails && table === "pipeline.events"),
          Error,
          "pipeline.events is unreachable",
        );

        return served.pool.query(sql, params);
      },
      release: () => void onOneConnection.push("release"),
    }),
  });
  globalThis.fetch = (async (input: unknown) => {
    outbound.push(String(input));

    return new Response("{}", { status: 500 });
  }) as typeof fetch;

  return {
    post: (caller: Caller = "person") => served.post(caller, URL),
    inserts: (table: string) =>
      statements
        .filter(({ sql }) => sql.includes(`INSERT INTO ${table}`))
        .map(({ params }) => params),
    outbound,
    onOneConnection,
  };
}

const MIRROR_OWNER_SQL = "lower(settings->>'public_mirror') = lower($1)";
const INSTALLATION_OF_OWNER_SQL = "lower(account_login) = lower($1)";
const IS_ONBOARDED_SQL = "onboarding_pr_merged = true";

function rowsFor(sql: string, seed: Seed): object[] {
  const answers: [string, object[]][] = [
    [MIRROR_OWNER_SQL, mirrorOwnerRows(seed)],
    [INSTALLATION_OF_OWNER_SQL, [installationRow(seed)]],
    [IS_ONBOARDED_SQL, seed.merged === false ? [] : [{ onboarded: 1 }]],
  ];

  return answers.find(([text]) => sql.includes(text))?.[1] ?? [];
}

function mirrorOwnerRows(seed: Seed): object[] {
  return seed.mirrorOf ? [{ full_name: seed.mirrorOf }] : [];
}

function installationRow(seed: Seed): object {
  return {
    installation_id: "1",
    account_login: "acme",
    suspended_at: seed.suspended ? new Date("2026-12-01T00:00:00Z") : null,
  };
}

describe("POST /api/repos/{owner}/{repo}/workflow-update", () => {
  useServedPersonEnv();
  beforeEach(() => {
    delete process.env.LORE_REPOSITORY_MOVES;
  });
  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it("answers a person 202 and puts one event naming the repository on the bus", async () => {
    const lore = world();

    const status = await lore.post();

    expect({
      status,
      events: lore
        .inserts("pipeline.events")
        .map((params) => params.slice(0, 4)),
    }).toEqual({
      status: 202,
      events: [
        [
          "repo.workflow_update.requested",
          "internal",
          JSON.stringify({ repo: "acme/app", moves_on: false }),
          "acme/app",
        ],
      ],
    });
  });

  it("writes one audit row naming the person by GitHub numeric id, the repository and the event", async () => {
    const lore = world();

    await lore.post();
    const dedupeKey = lore.inserts("pipeline.events").flat()[4];

    expect(
      lore
        .inserts("pipeline.audit_log")
        .map(([type, , repo, actor, payload]) => ({
          type,
          repo,
          actor,
          payload: JSON.parse(String(payload)) as object,
        })),
    ).toEqual([
      {
        type: "workflow_update_requested",
        repo: "acme/app",
        actor: "person:4242",
        payload: {
          event: "repo.workflow_update.requested",
          dedupe_key: dedupeKey,
          github_id: 4242,
          login: "ada",
        },
      },
    ]);
  });

  it("writes the audit row and the event in one transaction on one connection", async () => {
    const lore = world();

    await lore.post();

    expect(lore.onOneConnection).toEqual([
      "BEGIN",
      "insert pipeline.audit_log",
      "insert pipeline.events",
      "COMMIT",
      "release",
    ]);
  });

  it("answers 500 and rolls the audit row back when the event cannot be written, so no request is recorded that put nothing on the bus", async () => {
    const lore = world({ eventInsertFails: true });

    const status = await lore.post();

    expect({ status, did: lore.onOneConnection }).toEqual({
      status: 500,
      did: [
        "BEGIN",
        "insert pipeline.audit_log",
        "insert pipeline.events",
        "ROLLBACK",
        "release",
      ],
    });
  });

  it("makes no call to GitHub while it serves the person: the pull request is the stations' to open, as the App", async () => {
    const lore = world();

    await lore.post();

    expect(lore.outbound).toEqual([]);
  });

  it("carries the install's repository moves switch in the event, since the stations hold no copy of it", async () => {
    process.env.LORE_REPOSITORY_MOVES = "true";
    const lore = world();

    await lore.post();

    expect(lore.inserts("pipeline.events").flat()[2]).toBe(
      JSON.stringify({ repo: "acme/app", moves_on: true }),
    );
  });

  it("gives two requests in a row the same dedupe key, so the bus keeps one event and the stations run once", async () => {
    const lore = world();

    await lore.post();
    await lore.post();
    const keys = lore.inserts("pipeline.events").map((params) => params[4]);

    expect({ distinct: new Set(keys).size, first: keys[0] }).toEqual({
      distinct: 1,
      first: expect.stringMatching(/^workflow-update:acme\/app:/) as string,
    });
  });

  it("serves a token caller as other repository routes do, naming no person in the audit row", async () => {
    const lore = world();

    const status = await lore.post("service");

    expect({
      status,
      actor: lore.inserts("pipeline.audit_log").flat()[3],
    }).toEqual({ status: 202, actor: "token" });
  });

  async function refusalOf(seed: Seed) {
    const lore = world(seed);

    return {
      status: await lore.post(),
      events: lore.inserts("pipeline.events"),
      audits: lore.inserts("pipeline.audit_log"),
    };
  }

  it("refuses a repository whose onboarding pull request has not merged with 409 and produces no event and no audit row", async () => {
    expect(await refusalOf({ merged: false })).toEqual({
      status: 409,
      events: [],
      audits: [],
    });
  });

  it("refuses a repository that is another repository's mirror with 400 and produces no event and no audit row", async () => {
    expect(await refusalOf({ mirrorOf: "acme/private" })).toEqual({
      status: 400,
      events: [],
      audits: [],
    });
  });

  it("refuses a repository whose App installation is suspended with 403 and produces no event and no audit row", async () => {
    expect(await refusalOf({ suspended: true })).toEqual({
      status: 403,
      events: [],
      audits: [],
    });
  });
});
