import { describe, it, expect } from "vitest";
import { clusterModels } from "./cluster-models.js";

describe("clusterModels", () => {
  it("lists claude-haiku-4-5 and gpt-5.1 from east and west, with west's revoked key as its error", () => {
    const rawVersion = {
      sha: "abc",
      clusters: [
        {
          id: "east",
          models: {
            refreshedAt: "2026-11-28T09:00:00Z",
            vendors: [
              {
                vendor: "claude",
                provider: "anthropic",
                secretRefs: ["k"],
                error: "",
                models: [
                  { id: "claude-haiku-4-5", displayName: "Claude Haiku 4.5" },
                ],
              },
            ],
          },
        },
        {
          id: "west",
          models: {
            refreshedAt: "2026-11-28T08:00:00Z",
            vendors: [
              {
                vendor: "codex",
                provider: "openai",
                secretRefs: ["k2", "k3"],
                error: "k3: HTTP 401",
                models: [
                  { id: "gpt-5.1", displayName: "gpt-5.1" },
                  { id: "claude-haiku-4-5", displayName: "x" },
                ],
              },
            ],
          },
        },
      ],
    };

    expect(clusterModels(rawVersion)).toEqual({
      verified: true,
      models: ["claude-haiku-4-5", "gpt-5.1"],
      clusters: [
        { id: "east", refreshedAt: "2026-11-28T09:00:00Z", errors: [] },
        {
          id: "west",
          refreshedAt: "2026-11-28T08:00:00Z",
          errors: ["k3: HTTP 401"],
        },
      ],
    });
  });
});
