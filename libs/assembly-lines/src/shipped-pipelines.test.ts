import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pipelineProblems } from "@re-cinq/floor-pipeline";
import { shippedAgentPrompts } from "@re-cinq/lore-shared/project/agents/pipeline-agents.js";

const folder = new URL("./floor-pipelines/", import.meta.url);

function shippedPipelineFiles(): string[] {
  return readdirSync(folder).filter((file) => file.endsWith(".yaml"));
}

describe("the shipped floor pipeline files", () => {
  it("passes pipelineProblems with the shipped agent prompts for every shipped pipeline file", () => {
    const files = shippedPipelineFiles();
    const problemsByFile = files.map((file) => ({
      file,
      problems: pipelineProblems(
        readFileSync(new URL(file, folder), "utf8"),
        shippedAgentPrompts(),
      ),
    }));

    expect(files).toContain("code-review.yaml");
    expect(problemsByFile).toEqual(
      files.map((file) => ({ file, problems: [] })),
    );
  });
});
