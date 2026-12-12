import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const fakeAgents = {
  resolve: vi.fn(),
  list: vi.fn(),
};

vi.mock("../../../outbound/project-boot.js", () => ({
  projectFor: vi.fn(async () => ({
    agentDefs: fakeAgents,
  })),
}));

const BASE = "/api/repos/o/r/agent-definitions";
const originalEnv = { ...process.env };

const def = {
  name: "general",
  model: "claude-opus-4-8",
  timeout_minutes: 45,
  prompt: "Task: {description}",
  image: null,
  execution_mode: "claude-code",
  review_required: true,
  project_id: "p1",
};

const packSyncOf = (agents: string[]) =>
  JSON.stringify({
    repo: "acme/lore-pack",
    ref: null,
    commit: "9a7b72d96c4cbaadf77c7bcdc9f885dfb099c36d",
    applied_at: "2026-11-17T10:00:00.000Z",
    agent_count: agents.length,
    line_count: 0,
    extra_count: 0,
    refused_files: [],
    agents,
    pipelines: [],
    error: null,
    error_at: null,
  });

describe("routes — agents", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  function get(url: string, rows: unknown[] = []) {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows });

    return buildServer(() => pool as any).inject({
      method: "GET",
      url,
      headers: AUTH,
    });
  }

  it("returns 503 when the pool is null", async () => {
    const res = await buildServer(() => null).inject({
      method: "GET",
      url: BASE,
      headers: AUTH,
    });

    expect(res.statusCode).toBe(503);
  });

  describe("GET", () => {
    it("lists the repo's resolved agents", async () => {
      fakeAgents.list.mockResolvedValue([def]);
      const res = await get(BASE);

      expect(res.result).toEqual({
        agents: [{ ...def, pack_managed: false }],
      });
    });

    it("flags the org default of general and triage pack_managed and the project variant of triage not, when the pack manages both", async () => {
      process.env.LORE_PACK_REPO = "acme/lore-pack";
      fakeAgents.list.mockResolvedValue([
        { ...def, project_id: null },
        { ...def, name: "triage", project_id: "p1" },
        { ...def, name: "triage", project_id: null },
      ]);
      const res = await get(BASE, [
        { value: packSyncOf(["general", "triage"]) },
      ]);

      expect(
        (res.result as { agents: Array<Record<string, unknown>> }).agents.map(
          ({ name, project_id, pack_managed }) => ({
            name,
            project_id,
            pack_managed,
          }),
        ),
      ).toEqual([
        { name: "general", project_id: null, pack_managed: true },
        { name: "triage", project_id: "p1", pack_managed: false },
        { name: "triage", project_id: null, pack_managed: true },
      ]);
    });

    it("resolves one agent by name", async () => {
      fakeAgents.resolve.mockResolvedValue(def);
      const res = await get(`${BASE}/general`);

      expect(res.result).toEqual({ ...def, pack_managed: false });
      expect(fakeAgents.resolve).toHaveBeenCalledWith("general");
    });

    it("returns 404 when the agent does not exist", async () => {
      fakeAgents.resolve.mockResolvedValue(null);
      const res = await get(`${BASE}/nope`);

      expect(res.statusCode).toBe(404);
      expect(res.result).toEqual({
        error: "agent definition not found",
        name: "nope",
      });
    });
  });
});
