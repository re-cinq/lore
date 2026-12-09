import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  WORKFLOW_PR_BRANCH,
  workflowErrorOf,
} from "./workflow-update-status.js";

describe("workflowErrorOf", () => {
  it("answers the text the workflow step recorded, without the step's prefix", () => {
    expect(
      workflowErrorOf(
        "workflow: Error: GitHub refused the commit: Lore's App lacks the Workflows permission",
      ),
    ).toBe(
      "GitHub refused the commit: Lore's App lacks the Workflows permission",
    );
  });

  it("answers nothing for the error of another step, or for a row with no error", () => {
    expect(
      [
        "webhook: hook could not be created",
        "token: Error: no installation",
        "secret: Error: refused",
        "a workflow: mention inside another error",
        null,
      ].map(workflowErrorOf),
    ).toEqual([null, null, null, null, null]);
  });
});

describe("WORKFLOW_PR_BRANCH", () => {
  it("names the branch the stations open the workflow pull request from", () => {
    const stations = readFileSync(
      new URL(
        "../../../../stations/src/work/reconcile-repos/workflow-branch-proof.ts",
        import.meta.url,
      ),
      "utf8",
    );

    expect(stations).toContain(
      `export const WORKFLOW_PR_BRANCH = "${WORKFLOW_PR_BRANCH}";`,
    );
  });
});
