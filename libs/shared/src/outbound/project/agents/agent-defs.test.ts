import { describe, it, expect } from "vitest";
import { AgentDefs } from "./agent-defs.js";
import type { AgentDefinition, AgentDefsReadPort } from "./agent-defs-port.js";

function recordingDefs(
  calls: Array<{ method: string; args: unknown[] }> = [],
): AgentDefsReadPort {
  const def: AgentDefinition = {
    name: "general",
    model: "claude-sonnet-4-6",
    model_fallback: null,
    timeout_minutes: 30,
    prompt: "Task: {description}",
    image: null,
    execution_mode: "claude-code",
    review_required: true,
    config: null,
    project_id: null,
  };

  return {
    resolve: async (repo, name) => (
      calls.push({ method: "resolve", args: [repo, name] }),
      def
    ),
    list: async (repo) => (calls.push({ method: "list", args: [repo] }), [def]),
  };
}

describe("AgentDefs", () => {
  it("resolves a definition bound to the facade's repo", async () => {
    const calls: Array<{ method: string; args: unknown[] }> = [];
    const agentDefs = new AgentDefs("re-cinq/re-plan", recordingDefs(calls));

    expect((await agentDefs.resolve("general"))?.name).toBe("general");
    expect(calls).toContainEqual({
      method: "resolve",
      args: ["re-cinq/re-plan", "general"],
    });
  });

  it("lists definitions for the repo", async () => {
    const calls: Array<{ method: string; args: unknown[] }> = [];
    const agentDefs = new AgentDefs("re-cinq/re-plan", recordingDefs(calls));

    expect((await agentDefs.list()).map((a) => a.name)).toEqual(["general"]);
    expect(calls).toContainEqual({ method: "list", args: ["re-cinq/re-plan"] });
  });

  it("passes the repo's base_image from settings into resolve and list", async () => {
    const calls: Array<{ method: string; args: unknown[] }> = [];
    const defs: AgentDefsReadPort = {
      ...recordingDefs(calls),
      resolve: async (repo, name, baseImage) => {
        calls.push({ method: "resolve", args: [repo, name, baseImage] });

        return null;
      },
      list: async (repo, baseImage) => {
        calls.push({ method: "list", args: [repo, baseImage] });

        return [];
      },
    };
    const agentDefs = new AgentDefs("re-cinq/re-plan", defs, {
      rawSettings: async (repo) =>
        repo === "re-cinq/re-plan"
          ? { base_image: "ghcr.io/re-cinq/base:latest" }
          : null,
    });

    await agentDefs.resolve("general");
    await agentDefs.list();

    expect(calls).toEqual([
      {
        method: "resolve",
        args: ["re-cinq/re-plan", "general", "ghcr.io/re-cinq/base:latest"],
      },
      {
        method: "list",
        args: ["re-cinq/re-plan", "ghcr.io/re-cinq/base:latest"],
      },
    ]);
  });
});
