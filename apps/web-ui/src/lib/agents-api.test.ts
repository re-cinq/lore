import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  fetchAgentUsage,
  fetchDefinitionActivity,
  fetchRepoPack,
  listAgents,
  listOrgAgents,
  createAgent,
  updateAgent,
  saveOrgAgent,
  deleteAgent,
} from "./agents-api";
import type { AgentDefinition } from "./agents-mirror";
import { sessionToken } from "./session-token";

const realFetch = global.fetch;

const def: AgentDefinition = {
  name: "general",
  model: "claude-opus-4-8",
  timeout_minutes: 30,
  prompt: "Task: {description}",
  image: null,
  execution_mode: "claude-code",
  review_required: true,
  project_id: "p1",
  config: null,
};

const mockFetch = (status: number, body: unknown) => {
  global.fetch = vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  })) as unknown as typeof fetch;
};

beforeEach(() => {
  process.env.LORE_API_URL = "https://lore-api.test";
});
afterEach(() => {
  global.fetch = realFetch;
  delete process.env.LORE_API_URL;
  vi.restoreAllMocks();
});

describe("listAgents", () => {
  it("returns the agents envelope on 200", async () => {
    mockFetch(200, { agents: [def] });
    expect(await listAgents("o/r")).toEqual([def]);
  });

  it("returns [] when env is missing", async () => {
    delete process.env.LORE_API_URL;
    expect(await listAgents("o/r")).toEqual([]);
  });

  it("sends the signed-in person's session token to lore-api", async () => {
    const spy = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => ({ agents: [def] }),
    }));

    global.fetch = spy as unknown as typeof fetch;

    expect(await listAgents("o/r")).toEqual([def]);
    const init = spy.mock.calls[0][1] as RequestInit;

    expect((init.headers as Record<string, string>).authorization).toBe(
      "Bearer session-token",
    );
  });

  it("returns [] on a non-ok response", async () => {
    mockFetch(500, {});
    expect(await listAgents("o/r")).toEqual([]);
  });

  it("returns [] when fetch throws", async () => {
    global.fetch = vi.fn(async () => {
      throw new Error("down");
    }) as unknown as typeof fetch;
    expect(await listAgents("o/r")).toEqual([]);
  });

  it("returns [] when the envelope has no agents key", async () => {
    mockFetch(200, {});
    expect(await listAgents("o/r")).toEqual([]);
  });
});

describe("listOrgAgents", () => {
  it("returns the org catalog envelope on 200", async () => {
    mockFetch(200, { agents: [def] });
    expect(await listOrgAgents()).toEqual([def]);
  });

  it("returns [] when env is missing", async () => {
    delete process.env.LORE_API_URL;
    expect(await listOrgAgents()).toEqual([]);
  });

  it("returns [] on a non-ok response", async () => {
    mockFetch(503, { error: "db unavailable" });
    expect(await listOrgAgents()).toEqual([]);
  });

  it("returns [] when fetch throws", async () => {
    global.fetch = vi.fn(async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    expect(await listOrgAgents()).toEqual([]);
  });

  it("returns [] when the envelope has no agents key", async () => {
    mockFetch(200, {});
    expect(await listOrgAgents()).toEqual([]);
  });
});

describe("fetchAgentUsage", () => {
  it("keys the usage entries by definition name on 200", async () => {
    mockFetch(200, {
      usage: [
        {
          name: "implementation",
          used_by: [
            {
              blueprint: "implementation",
              node_id: "implement",
              inherited: true,
            },
          ],
        },
      ],
    });
    expect(await fetchAgentUsage()).toEqual({
      refs: {
        implementation: [
          {
            blueprint: "implementation",
            node_id: "implement",
            inherited: true,
          },
        ],
      },
    });
  });

  it("returns null when env is missing — unknown, never known-empty", async () => {
    delete process.env.LORE_API_URL;
    expect(await fetchAgentUsage()).toBeNull();
  });

  it("returns null on a non-ok response (a stale lore-api 404s exactly here)", async () => {
    mockFetch(404, { error: "Not Found" });
    expect(await fetchAgentUsage()).toBeNull();
  });

  it("returns null when fetch throws", async () => {
    global.fetch = vi.fn(async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    expect(await fetchAgentUsage()).toBeNull();
  });

  it("an ok response with no usage key is a known-empty envelope, not unknown", async () => {
    mockFetch(200, {});
    expect(await fetchAgentUsage()).toEqual({ refs: {} });
  });
});

describe("saveOrgAgent", () => {
  it("PUTs the org-default resource and returns ok", async () => {
    const spy = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => ({ agent: { ...def, project_id: null } }),
    }));

    global.fetch = spy as unknown as typeof fetch;
    const r = await saveOrgAgent({ name: "general", model: "claude-opus-4-8" });

    expect(r).toEqual({ status: "ok", agent: { ...def, project_id: null } });
    expect(spy.mock.calls[0][0]).toBe(
      "https://lore-api.test/api/agent-definitions/general",
    );
    expect((spy.mock.calls[0][1] as RequestInit).method).toBe("PUT");
  });

  it("maps a 400 image_org_gated response to an error message", async () => {
    mockFetch(400, { error: "image_org_gated", detail: "per-repo only" });
    expect(await saveOrgAgent({ name: "general", image: "x" })).toEqual({
      status: "error",
      message: "image_org_gated",
    });
  });

  it("names the first issue of a 400 invalid_agent: the MCP server with no url", async () => {
    mockFetch(400, {
      error: "invalid_agent",
      issues: [
        {
          path: ["mcp_servers", 0],
          message: "a stdio server needs a command, any other a url",
        },
      ],
    });
    expect(await saveOrgAgent({ name: "general" })).toEqual({
      status: "error",
      message:
        "invalid_agent: mcp_servers.0: a stdio server needs a command, any other a url",
    });
  });

  it("returns unconfigured when there is no session to save an org default with", async () => {
    vi.mocked(sessionToken).mockResolvedValueOnce(null);
    expect(await saveOrgAgent({ name: "general" })).toEqual({
      status: "unconfigured",
    });
  });
});

describe("createAgent and updateAgent", () => {
  it("returns unconfigured when there is no session to create an agent with", async () => {
    vi.mocked(sessionToken).mockResolvedValueOnce(null);
    expect(await createAgent("o/r", { name: "general" })).toEqual({
      status: "unconfigured",
    });
  });

  it("POSTs to the collection on create and returns ok", async () => {
    const spy = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => ({ agent: def }),
    }));

    global.fetch = spy as unknown as typeof fetch;
    const r = await createAgent("o/r", { name: "general" });

    expect(r).toEqual({ status: "ok", agent: def });
    expect(spy.mock.calls[0][0]).toBe(
      "https://lore-api.test/api/repos/o/r/agent-definitions",
    );
    expect((spy.mock.calls[0][1] as RequestInit).method).toBe("POST");
  });

  it("PUTs to the named resource on update with the approval header", async () => {
    const spy = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => ({ agent: def }),
    }));

    global.fetch = spy as unknown as typeof fetch;
    await updateAgent(
      "o/r",
      { name: "general", image: "golang:1.23" },
      "o/r#5",
    );
    expect(spy.mock.calls[0][0]).toBe(
      "https://lore-api.test/api/repos/o/r/agent-definitions/general",
    );
    const init = spy.mock.calls[0][1] as RequestInit;

    expect(init.method).toBe("PUT");
    expect((init.headers as Record<string, string>)["x-lore-approval-pr"]).toBe(
      "o/r#5",
    );
  });

  it("maps 403 two_key_required", async () => {
    mockFetch(403, { error: "two_key_required", detail: "need PR" });
    expect(await createAgent("o/r", { name: "general", image: "x" })).toEqual({
      status: "two_key_required",
      detail: "need PR",
    });
  });

  it("maps 403 codeowners_check_failed", async () => {
    mockFetch(403, {
      error: "codeowners_check_failed",
      code: "approver_not_codeowner",
      detail: "nope",
    });
    expect(
      await createAgent("o/r", { name: "general", image: "x" }, "o/r#5"),
    ).toEqual({
      status: "codeowners_failed",
      code: "approver_not_codeowner",
      detail: "nope",
    });
  });

  it("maps other non-ok responses to an error", async () => {
    mockFetch(400, { error: "invalid_agent" });
    expect(await createAgent("o/r", { name: "general" })).toEqual({
      status: "error",
      message: "invalid_agent",
    });
  });

  it("returns an error when fetch throws", async () => {
    global.fetch = vi.fn(async () => {
      throw new Error("network");
    }) as unknown as typeof fetch;
    expect(await createAgent("o/r", { name: "general" })).toEqual({
      status: "error",
      message: "network",
    });
  });
});

describe("deleteAgent", () => {
  it("returns unconfigured when env is missing", async () => {
    delete process.env.LORE_API_URL;
    expect(await deleteAgent("o/r", "general")).toEqual({
      status: "unconfigured",
    });
  });

  it("returns ok on a 200", async () => {
    mockFetch(200, {});
    expect(await deleteAgent("o/r", "general")).toEqual({
      status: "ok",
      agent: { name: "general" },
    });
  });

  it("maps a non-ok response to an error", async () => {
    mockFetch(404, { error: "not found" });
    expect(await deleteAgent("o/r", "general")).toEqual({
      status: "error",
      message: "not found",
    });
  });

  it("returns an error when fetch throws", async () => {
    global.fetch = vi.fn(async () => {
      throw new Error("boom");
    }) as unknown as typeof fetch;
    expect(await deleteAgent("o/r", "general")).toEqual({
      status: "error",
      message: "boom",
    });
  });
});

const LOOP_DOD_ACTIVITY = {
  name: "loop-dod",
  visits: 12,
  cost_usd: 3.4,
  tokens_in: 1_000_000,
  tokens_out: 300_000,
};

describe("fetchDefinitionActivity", () => {
  it("asks for re-cinq/lore's activity alone and keys loop-dod's row by name", async () => {
    mockFetch(200, {
      since: "2026-11-03T00:00:00Z",
      activity: [LOOP_DOD_ACTIVITY],
    });

    expect(await fetchDefinitionActivity("re-cinq/lore")).toEqual({
      "loop-dod": LOOP_DOD_ACTIVITY,
    });
    expect(vi.mocked(global.fetch).mock.calls[0][0]).toEqual(
      "https://lore-api.test/api/agent-definitions/activity?repo=re-cinq%2Flore",
    );
  });

  it("asks for the org-wide activity when no repo is named", async () => {
    mockFetch(200, { since: "2026-11-03T00:00:00Z", activity: [] });

    expect(await fetchDefinitionActivity()).toEqual({});
    expect(vi.mocked(global.fetch).mock.calls[0][0]).toEqual(
      "https://lore-api.test/api/agent-definitions/activity",
    );
  });

  it("returns null when the endpoint answers 503, so unknown never reads as no runs", async () => {
    mockFetch(503, { error: "floor unavailable" });

    expect(await fetchDefinitionActivity("re-cinq/lore")).toBeNull();
  });

  it("gives up on re-cinq/lore's activity after 5 seconds, so a slow floor does not hold the Agents tab for the catalog's 15", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");

    mockFetch(200, { since: "2026-11-03T00:00:00Z", activity: [] });
    await fetchDefinitionActivity("re-cinq/lore");

    expect(timeout.mock.calls).toEqual([[5_000]]);
    timeout.mockRestore();
  });
});

describe("fetchRepoPack", () => {
  const pack = {
    sync: null,
    agents: [
      {
        name: "reviewer",
        sources: { model: { layer: "lore" as const, file: null } },
      },
    ],
  };

  it("answers acme/widgets' pack body from its pack path", async () => {
    mockFetch(200, pack);

    expect(await fetchRepoPack("acme/widgets")).toEqual(pack);
    expect(vi.mocked(global.fetch).mock.calls[0][0]).toEqual(
      "https://lore-api.test/api/repos/acme/widgets/pack",
    );
  });

  it("answers null on a 500, so unknown never reads as never synced", async () => {
    mockFetch(500, { error: "boom" });

    expect(await fetchRepoPack("acme/widgets")).toBeNull();
  });

  it("answers null when fetch throws", async () => {
    global.fetch = vi.fn(async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;

    expect(await fetchRepoPack("acme/widgets")).toBeNull();
  });
});
