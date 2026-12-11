import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const BASE = "/api/skill-definitions";
const originalEnv = { ...process.env };

const HELP = [
  "Body",
  "<!-- lore-help:begin -->",
  "**Summary.** Runs TDD.",
  "**Usage:** /tdd-loop",
  "<!-- lore-help:end -->",
].join("\n");

const storedRow = {
  name: "tdd-loop",
  title: "TDD loop",
  description: "",
  model: null,
  content: HELP,
  enabled: true,
  project_id: null,
};

const storedSkill = {
  name: "tdd-loop",
  title: "TDD loop",
  description: "",
  model: null,
  content: HELP,
  enabled: true,
  projectId: null,
};

function send(
  pool: ReturnType<typeof makePool>,
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  payload?: unknown,
) {
  return buildServer(() => pool as never).inject({
    method,
    url,
    headers: AUTH,
    payload: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

function getAskingFor(
  pool: ReturnType<typeof makePool>,
  url: string,
  headers: Record<string, string>,
) {
  return buildServer(() => pool as never).inject({
    method: "GET",
    url,
    headers: { ...AUTH, ...headers },
  });
}

function writesOf(pool: ReturnType<typeof makePool>): string[] {
  return pool.query.mock.calls
    .map(([text]) => String(text))
    .filter((text) => /\b(INSERT|UPDATE|DELETE)\b/i.test(text));
}

function poolAnswering(rows: unknown[], rowCount = rows.length) {
  const pool = makePool();

  pool.query.mockResolvedValue({ rows, rowCount });

  return pool;
}

const packSyncOf = (skills: string[]) =>
  JSON.stringify({
    repo: "acme/lore-pack",
    ref: null,
    commit: "9a7b72d96c4cbaadf77c7bcdc9f885dfb099c36d",
    applied_at: "2026-11-17T10:00:00.000Z",
    agent_count: 0,
    line_count: 0,
    extra_count: 0,
    refused_files: [],
    agents: [],
    pipelines: [],
    skill_count: skills.length,
    skills,
    error: null,
    error_at: null,
  });

function poolOfPack(skills: string[], rows: unknown[]) {
  const pool = makePool();

  pool.query.mockImplementation(async (sql: string) =>
    sql.includes("lore.settings")
      ? { rows: [{ value: packSyncOf(skills) }], rowCount: 1 }
      : { rows, rowCount: rows.length },
  );

  return pool;
}

describe("skill-definitions routes", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("GET lists the org-level tdd-loop skill", async () => {
    const res = await send(poolAnswering([storedRow]), "GET", BASE);

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.payload)).toEqual({
      skills: [{ ...storedSkill, pack_managed: false }],
    });
  });

  it("GET names the repository only through the caller's token: answers the organisation's tdd-loop to a token no run owns, whatever acme/widgets the query and the x-repo header name", async () => {
    const pool = poolAnswering([storedRow]);

    const res = await getAskingFor(pool, `${BASE}/tdd-loop?repo=acme/widgets`, {
      "x-repo": "acme/widgets",
      "x-lore-repo": "acme/widgets",
    });

    expect({
      status: res.statusCode,
      body: JSON.parse(res.payload),
      sql: pool.query.mock.calls.map(([text, params]) => ({
        organisationOnly: /project_id IS NULL/.test(String(text)),
        params,
      })),
    }).toEqual({
      status: 200,
      body: { skill: storedSkill },
      sql: [{ organisationOnly: true, params: ["tdd-loop"] }],
    });
  });

  it("GET answers 404 for ghost, which the organisation does not hold, writing nothing", async () => {
    const pool = poolAnswering([]);
    const res = await send(pool, "GET", `${BASE}/ghost`);

    expect({ status: res.statusCode, writes: writesOf(pool) }).toEqual({
      status: 404,
      writes: [],
    });
  });

  it("GET answers 404 for the disabled organisation skill tdd-loop, writing nothing", async () => {
    const pool = poolAnswering([{ ...storedRow, enabled: false }]);
    const res = await send(pool, "GET", `${BASE}/tdd-loop`);

    expect({ status: res.statusCode, writes: writesOf(pool) }).toEqual({
      status: 404,
      writes: [],
    });
  });

  it("POST creates tdd-loop and returns the stored row", async () => {
    const pool = poolAnswering([storedRow]);
    const res = await send(pool, "POST", BASE, {
      name: "tdd-loop",
      title: "TDD loop",
      content: HELP,
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.payload)).toEqual({ ok: true, skill: storedSkill });
    expect(pool.query.mock.calls[0]?.[1]).toEqual([
      "tdd-loop",
      "TDD loop",
      "",
      null,
      HELP,
      undefined,
    ]);
  });

  it("POST answers 409 when tdd-loop already exists", async () => {
    const res = await send(poolAnswering([]), "POST", BASE, {
      name: "tdd-loop",
      title: "TDD loop",
      content: HELP,
    });

    expect(res.statusCode).toBe(409);
  });

  it("POST answers 400 when the content has no lore-help block", async () => {
    const pool = poolAnswering([storedRow]);
    const res = await send(pool, "POST", BASE, {
      name: "tdd-loop",
      title: "TDD loop",
      content: "no help here",
    });

    expect(res.statusCode).toBe(400);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it("PUT answers 404 when no skill named ghost exists", async () => {
    const res = await send(poolAnswering([]), "PUT", `${BASE}/ghost`, {
      title: "Ghost",
      content: HELP,
    });

    expect(res.statusCode).toBe(404);
  });

  it("DELETE removes tdd-loop", async () => {
    const res = await send(
      poolAnswering([{ name: "tdd-loop" }]),
      "DELETE",
      `${BASE}/tdd-loop`,
    );

    expect(JSON.parse(res.payload)).toEqual({ ok: true, deleted: "tdd-loop" });
  });

  it("DELETE answers 404 when no skill named ghost exists", async () => {
    const res = await send(poolAnswering([]), "DELETE", `${BASE}/ghost`);

    expect(res.statusCode).toBe(404);
  });

  it("lists tdd-loop with pack_managed true while the pack sets it", async () => {
    process.env.LORE_PACK_REPO = "acme/lore-pack";

    const res = await send(poolOfPack(["tdd-loop"], [storedRow]), "GET", BASE);

    expect(JSON.parse(res.payload)).toEqual({
      skills: [{ ...storedSkill, pack_managed: true }],
    });
  });

  it("answers 409 pack_managed to PUT tdd-loop while the pack sets it", async () => {
    process.env.LORE_PACK_REPO = "acme/lore-pack";
    const pool = poolOfPack(["tdd-loop"], [storedRow]);

    const res = await send(pool, "PUT", `${BASE}/tdd-loop`, {
      title: "Mine",
      content: HELP,
    });

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 409,
      body: { error: "pack_managed" },
    });
    expect(
      pool.query.mock.calls.filter(([sql]) => sql.includes("UPDATE")),
    ).toEqual([]);
  });

  it("answers 409 pack_managed to DELETE tdd-loop while the pack sets it", async () => {
    process.env.LORE_PACK_REPO = "acme/lore-pack";
    const pool = poolOfPack(["tdd-loop"], [{ name: "tdd-loop" }]);

    const res = await send(pool, "DELETE", `${BASE}/tdd-loop`);

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 409,
      body: { error: "pack_managed" },
    });
    expect(
      pool.query.mock.calls.filter(([sql]) => sql.includes("DELETE")),
    ).toEqual([]);
  });

  it("accepts PUT tdd-loop once LORE_PACK_REPO is unset", async () => {
    delete process.env.LORE_PACK_REPO;

    const res = await send(
      poolOfPack(["tdd-loop"], [storedRow]),
      "PUT",
      `${BASE}/tdd-loop`,
      { title: "TDD loop", content: HELP },
    );

    expect(res.statusCode).toBe(200);
  });
});
