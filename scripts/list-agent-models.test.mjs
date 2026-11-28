import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { agentModelCounts } from "./list-agent-models.mjs";

const fixtureDir = fileURLToPath(
  new URL("./fixtures/agent-models", import.meta.url),
);

test("counts claude-sonnet-5-5 twice and gemini-4-argon once, and not the skill under skills/", () => {
  assert.deepEqual(agentModelCounts(fixtureDir), [
    { model: "claude-sonnet-5-5", agents: 2 },
    { model: "gemini-4-argon", agents: 1 },
  ]);
});
