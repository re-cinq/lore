import { describe, it, expect, afterEach, vi } from "vitest";
import type { AgentActivity } from "@re-cinq/lore-shared/project/agents/agent-activity.js";
import { orgActivity, readDefinitionActivity } from "./definition-activity.js";

const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;

const REVIEW_STORY_ROW = {
  key: "review-story",
  visits: 9,
  costUsd: 3.5,
  tokensIn: 900,
  tokensOut: 90,
  visitsMissingCost: 0,
  unpriced: [],
};

describe("orgActivity", () => {
  afterEach(() => {
    process.env = { ...originalEnv };
    globalThis.fetch = originalFetch;
  });

  it("answers no organisation activity on a deployment given no floor", () => {
    delete process.env.FLOOR_API_URL;
    delete process.env.FLOOR_SERVICE_TOKEN;

    expect(orgActivity()).toBeNull();
  });

  it("reads review-story's 9 visits from the floor's costs grouped by station since 2026-11-03", async () => {
    process.env.FLOOR_API_URL = "https://floor.test";
    process.env.FLOOR_SERVICE_TOKEN = "floor-token";
    const fetched = vi.fn(
      async (_url: unknown) =>
        new Response(JSON.stringify({ items: [REVIEW_STORY_ROW] })),
    );

    globalThis.fetch = fetched as unknown as typeof fetch;

    const read = await readDefinitionActivity(
      orgActivity() as AgentActivity,
      new Date("2026-12-03T12:00:00Z"),
    );

    expect(read).toEqual({
      since: "2026-11-03T12:00:00.000Z",
      activity: [
        {
          name: "review-story",
          visits: 9,
          costUsd: 3.5,
          tokensIn: 900,
          tokensOut: 90,
        },
      ],
    });
    expect(String(fetched.mock.calls[0]?.[0])).toMatch(
      /^https:\/\/floor\.test\/costs\?since=2026-11-03T12%3A00%3A00\.000Z&group=station$/,
    );
  });

  it("rejects with the floor's problem when the floor answers 500, never an empty activity", async () => {
    process.env.FLOOR_API_URL = "https://floor.test";
    process.env.FLOOR_SERVICE_TOKEN = "floor-token";
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ title: "costs unavailable" }), {
        status: 500,
      })) as unknown as typeof fetch;

    await expect(
      readDefinitionActivity(
        orgActivity() as AgentActivity,
        new Date("2026-12-03T12:00:00Z"),
      ),
    ).rejects.toMatchObject({ name: "FloorProblem" });
  });
});
