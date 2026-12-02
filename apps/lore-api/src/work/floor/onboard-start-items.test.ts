import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readPipelineFile } from "@re-cinq/floor-pipeline";
import { recordedPlanFloor } from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { startOnboardRun } from "@re-cinq/lore-shared/onboard/floor-onboard.js";

const ONBOARD_LINE_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../libs/assembly-lines/src/floor-pipelines/onboard.yaml",
);

describe("startOnboardRun", () => {
  it("starts the shipped onboard line with every declared argument, each of its kind, when no person token is given", async () => {
    const { floor, requests } = recordedPlanFloor();
    const declaredArgs = readPipelineFile(
      readFileSync(ONBOARD_LINE_FILE, "utf-8"),
    ).line?.args;

    await startOnboardRun(
      {
        runsOf: async (repo) => new FloorRuns(repo, floor),
        blobs: floor.blobs,
      },
      {
        repo: "re-cinq/app",
        branch: "lore/onboard/1234abcd",
        taskId: "1234abcd-0000-4000-8000-000000000000",
        ticket: "ticket",
        startedBy: "person:1",
      },
    );

    const startItems = (
      requests.at(-1)?.body as {
        startItems: Record<string, { kind: string }>;
      }
    ).startItems;

    expect(
      Object.fromEntries(
        Object.keys(declaredArgs ?? {}).map((name) => [
          name,
          startItems[name]?.kind,
        ]),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(declaredArgs ?? {}).map(([name, arg]) => [
          name,
          arg.kind,
        ]),
      ),
    );
  });
});
