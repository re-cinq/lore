import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { InMemoryAudit } from "@re-cinq/lore-shared/project/audit/audit-memory.js";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { FloorProblem } from "@re-cinq/lore-shared/floor/floor-client.js";
import type { RepoSecretsFloor } from "../../../work/repo-secrets/repo-secrets.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { repoSecretsRoutes } from "./repo-secrets.js";

const originalEnv = { ...process.env };
const SECRET = "agent-secrets-acme-shop-c566806a55dcd4dd";
const BASE = "/api/repos/acme/shop/secrets";

function floorHolding(keys: string[], refusal?: Error) {
  const asked: string[] = [];
  const floor: RepoSecretsFloor = {
    view: async (repo) => ({
      repo,
      secret: SECRET,
      clusters: [
        { clusterId: "east", ready: true, keys, pending: [], failed: [] },
      ],
    }),
    setKey: async (repo, key, value) => {
      if (refusal) {
        throw refusal;
      }
      asked.push(`set ${repo} ${key} ${value}`);

      return { secret: SECRET, skipped: [] };
    },
    deleteKey: async (repo, key) => {
      asked.push(`delete ${repo} ${key}`);

      return { secret: SECRET, skipped: ["west"] };
    },
  };

  return { floor, asked };
}

async function call(
  request: { method: "GET" | "PUT" | "DELETE"; url: string; payload?: object },
  { floor, asked }: ReturnType<typeof floorHolding> = floorHolding([]),
) {
  const audit = new InMemoryAudit();
  const server = Hapi.server();

  registerBearerScope(server, () => makePool() as never);
  server.route(
    repoSecretsRoutes(
      () => ({}) as Pool,
      () => ({ floor, audit }),
    ),
  );
  const res = await server.inject({ ...request, headers: AUTH });

  return {
    status: res.statusCode,
    body: JSON.parse(res.payload || "{}"),
    asked,
    audited: audit.entries.map((entry) => entry.event_type),
  };
}

describe("repository secrets routes", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.FLOOR_API_URL = "http://floor.test";
    process.env.FLOOR_SERVICE_TOKEN = "floor-token";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("lists the repository's keys with the name of its Secret, and no value", async () => {
    const { status, body } = await call(
      { method: "GET", url: BASE },
      floorHolding(["npm-token"]),
    );

    expect({ status, body }).toEqual({
      status: 200,
      body: {
        secret_name: SECRET,
        available: true,
        keys: [{ key: "npm-token", state: "set", error: null }],
      },
    });
  });

  it("sets a key with 202, hands the value to the floor and records the change", async () => {
    const { status, body, asked, audited } = await call({
      method: "PUT",
      url: `${BASE}/npm-token`,
      payload: { value: "npm_s3cret" },
    });

    expect({ status, body, asked, audited }).toEqual({
      status: 202,
      body: { ok: true, skipped_clusters: [] },
      asked: ["set github.com/acme/shop npm-token npm_s3cret"],
      audited: ["repo_secret_set"],
    });
  });

  it("removes a key with 202 and answers the clusters it could not reach", async () => {
    const { status, body, asked, audited } = await call({
      method: "DELETE",
      url: `${BASE}/npm-token`,
    });

    expect({ status, body, asked, audited }).toEqual({
      status: 202,
      body: { ok: true, skipped_clusters: ["west"] },
      asked: ["delete github.com/acme/shop npm-token"],
      audited: ["repo_secret_deleted"],
    });
  });

  it.each([
    {
      label: "a key with a space",
      key: "npm%20token",
      payload: { value: "x" },
    },
    {
      label: "a key with a slash",
      key: "npm%2Ftoken",
      payload: { value: "x" },
    },
    { label: "an empty value", key: "npm-token", payload: { value: "" } },
    { label: "no value", key: "npm-token", payload: {} },
    {
      label: "a value over 64 KiB",
      key: "npm-token",
      payload: { value: "x".repeat(65_537) },
    },
    {
      label: "a field it does not know",
      key: "npm-token",
      payload: { value: "x", secret_name: "agent-secrets" },
    },
  ])(
    "answers 400 to a set with $label and asks the floor nothing",
    async ({ key, payload }) => {
      const { status, asked } = await call({
        method: "PUT",
        url: `${BASE}/${key}`,
        payload,
      });

      expect({ status, asked }).toEqual({ status: 400, asked: [] });
    },
  );

  it("answers 409 with the floor's reason when no cluster can take the secret, and records nothing", async () => {
    const refusal = new FloorProblem(
      {
        type: "about:blank",
        title: "Conflict",
        status: 409,
        detail: "no live cluster has reported a sealing key",
      },
      { method: "PUT", path: "/repository-secrets/keys/npm-token" },
    );
    const { status, body, audited } = await call(
      { method: "PUT", url: `${BASE}/npm-token`, payload: { value: "x" } },
      floorHolding([], refusal),
    );

    expect({ status, error: body.error, audited }).toEqual({
      status: 409,
      error: "no live cluster has reported a sealing key",
      audited: [],
    });
  });

  it("answers 503 no_floor when the floor is too old to have a secrets API", async () => {
    const refusal = new FloorProblem(
      { type: "about:blank", title: "Not Found", status: 404 },
      { method: "PUT", path: "/repository-secrets/keys/npm-token" },
    );
    const { status, body, audited } = await call(
      { method: "PUT", url: `${BASE}/npm-token`, payload: { value: "x" } },
      floorHolding([], refusal),
    );

    expect({ status, error: body.error, audited }).toEqual({
      status: 503,
      error: "no_floor",
      audited: [],
    });
  });

  it("answers 503 no_floor when the install has no floor", async () => {
    delete process.env.FLOOR_API_URL;
    const { status, body } = await call({ method: "GET", url: BASE });

    expect({ status, error: body.error }).toEqual({
      status: 503,
      error: "no_floor",
    });
  });
});
