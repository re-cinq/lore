import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  checkedToolHandlers,
  toolHandlers,
} from "../shared/tool-test-helpers.js";
import { registerPlanReadTool } from "./plan-read.js";

const fetchMock = vi.fn();
const planRead = toolHandlers(registerPlanReadTool, "full")["lore_plan_read"];
const planId = "b4b2026f-1111-2222-3333-444455556666";

describe("lore_plan_read", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("LORE_API_URL", "https://lore-api.example.com");
    vi.stubEnv("LORE_INGEST_TOKEN", "tok");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("returns the agent view read from GET /api/plans/:id/agent-view with the bearer token", async () => {
    const view = { sections: [{ id: "s1", heading: "Goals" }] };

    fetchMock.mockResolvedValue({ ok: true, json: async () => view });

    const result = await planRead({ plan_id: planId });

    expect({
      answer: JSON.parse(result.content[0].text),
      call: fetchMock.mock.calls[0],
    }).toMatchObject({
      answer: view,
      call: [
        `https://lore-api.example.com/api/plans/${planId}/agent-view`,
        { headers: { Authorization: "Bearer tok" } },
      ],
    });
  });

  it("asks lore-api for a plan and nothing else, whatever the id holds", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });

    await planRead({ plan_id: "x/../../repos/a/b/webhook/secret?" });

    const asked = new URL(fetchMock.mock.calls[0][0] as string);

    expect({ path: asked.pathname, search: asked.search }).toEqual({
      path: "/api/plans/x%2F..%2F..%2Frepos%2Fa%2Fb%2Fwebhook%2Fsecret%3F/agent-view",
      search: "",
    });
  });

  it.each([".", "..", ""])(
    "refuses plan id %j at the registered tool and asks lore-api nothing",
    async (plan_id) => {
      const registered = checkedToolHandlers(registerPlanReadTool, "agent")[
        "lore_plan_read"
      ];

      await expect(registered({ plan_id })).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("asks for a configured LORE_API_URL when the env is unset", async () => {
    vi.stubEnv("LORE_API_URL", "");

    expect((await planRead({ plan_id: planId })).content[0].text).toBe(
      "Reading a plan requires a configured LORE_API_URL.",
    );
  });

  it("reports a denied token on a 403", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      statusText: "Forbidden",
    });

    expect((await planRead({ plan_id: planId })).content[0].text).toContain(
      "denied access for lore_plan_read",
    );
  });

  it("answers refine with sections and brief beside the plan's sections when pending, and omits refine when none is", async () => {
    const withRefine = {
      refine: {
        sections: [{ slot: "intent", title: "Intent" }],
        slot: "intent",
        title: "Intent",
        brief: "Refine Intent.",
      },
      sections: [{ slot: "intent", title: "Intent", blocks: [] }],
    };
    const withoutRefine = {
      sections: [{ slot: "intent", title: "Intent", blocks: [] }],
    };

    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => withRefine })
      .mockResolvedValueOnce({ ok: true, json: async () => withoutRefine });

    const pending = JSON.parse(
      (await planRead({ plan_id: planId })).content[0].text,
    ) as Record<string, unknown>;
    const idle = JSON.parse(
      (await planRead({ plan_id: planId })).content[0].text,
    ) as Record<string, unknown>;

    expect({
      calledUrl: fetchMock.mock.calls[0]?.[0],
      pending,
      idle,
    }).toEqual({
      calledUrl: `https://lore-api.example.com/api/plans/${planId}/agent-view`,
      pending: withRefine,
      idle: withoutRefine,
    });
  });
});
