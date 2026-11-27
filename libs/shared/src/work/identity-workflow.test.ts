import { describe, expect, it } from "vitest";
import { identityWorkflow, installedAsAccepted } from "./identity-workflow.js";
import { LORE_INGEST_WORKFLOW_CONTENT } from "./ingest-workflow.js";
import { TRACE_IMPACT_WORKFLOW_CONTENT } from "./trace-impact-workflow.js";

describe("identityWorkflow", () => {
  it("cuts the shared-token path out of both canonical workflows and trades the identity token", () => {
    for (const canonical of [
      LORE_INGEST_WORKFLOW_CONTENT,
      TRACE_IMPACT_WORKFLOW_CONTENT,
    ]) {
      const moved = identityWorkflow(canonical);

      expect(moved).not.toEqual(canonical);
      expect(moved).not.toContain("LORE_INGEST_TOKEN");
      expect(moved).not.toContain("vars.LORE_CI_AUTH");
    }
  });

  it("accepts the two-mode and moved forms and rejects a line in neither", () => {
    const moved = identityWorkflow(LORE_INGEST_WORKFLOW_CONTENT);
    const changed = moved.replace("lore-graph-projection", "other-group");

    expect({
      twoMode:
        installedAsAccepted(
          LORE_INGEST_WORKFLOW_CONTENT,
          LORE_INGEST_WORKFLOW_CONTENT,
        ) === LORE_INGEST_WORKFLOW_CONTENT,
      moved: installedAsAccepted(moved, LORE_INGEST_WORKFLOW_CONTENT) === moved,
      changed:
        installedAsAccepted(changed, LORE_INGEST_WORKFLOW_CONTENT) === changed,
    }).toEqual({ twoMode: true, moved: true, changed: false });
  });
});
