import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { registerBearerScope } from "../../http/bearer-scope.js";
import {
  packExportVariantsRoute,
  type AgentOverridesExport,
} from "./pack-export-variants.js";
import type { ExportAgentOverridesResult } from "../../../work/pack/export-agent-overrides-result.js";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };
const POOL = {} as Pool;
const RESULT: ExportAgentOverridesResult = {
  dry_run: true,
  repos: [
    {
      repo: "acme/widgets",
      files: [{ path: ".lore/agents/reviewer.md", content: "---\n\n---\n" }],
      pull_url: null,
      skipped: null,
      error: null,
    },
  ],
};

async function post(payload: object, pool: Pool | null = POOL) {
  const asked: { dryRun: boolean }[] = [];
  const exportOverrides: AgentOverridesExport = async (_pool, options) => {
    asked.push(options);

    return RESULT;
  };
  const server = Hapi.server();

  registerBearerScope(server, () => makePool() as never);
  server.route(packExportVariantsRoute(() => pool, exportOverrides));
  const res = await server.inject({
    method: "POST",
    url: "/api/pack/export-variants",
    headers: AUTH,
    payload,
  });

  return { status: res.statusCode, body: JSON.parse(res.payload), asked };
}

describe("POST /api/pack/export-variants", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("exports as a dry run and answers the result when the body is empty", async () => {
    expect(await post({})).toEqual({
      status: 200,
      body: RESULT,
      asked: [{ dryRun: true }],
    });
  });

  it("exports for real when the body sets dry_run false", async () => {
    expect((await post({ dry_run: false })).asked).toEqual([{ dryRun: false }]);
  });

  it("answers 400 and exports nothing when dry_run is not a boolean", async () => {
    expect(await post({ dry_run: "no" })).toMatchObject({
      status: 400,
      asked: [],
    });
  });

  it("answers 503 when the server has no database", async () => {
    expect(await post({}, null)).toMatchObject({ status: 503, asked: [] });
  });
});
