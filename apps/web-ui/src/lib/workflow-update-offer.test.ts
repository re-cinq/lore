import { describe, expect, it, vi } from "vitest";
import { LORE_INGEST_WORKFLOW_VERSION } from "./ingest-workflow";
import { workflowUpdateOffered } from "./workflow-update-offer";

const CURRENT = `# lore-ingest-version: ${LORE_INGEST_WORKFLOW_VERSION}\nname: lore-ingest\n`;
const STALE = "# lore-ingest-version: 1\nname: lore-ingest\n";
const MERGED = { full_name: "acme/app", onboarding_pr_merged: true };

const personWith = (level: "write" | "read", content: string | null) => ({
  ingestWorkflow: vi.fn(async () => content),
  hasWrite: vi.fn(async () => level === "write"),
});

describe("whether the overview offers Update workflows", () => {
  it("offers it to a person with write when the ingest workflow is stale", async () => {
    expect(
      await workflowUpdateOffered(MERGED, personWith("write", STALE)),
    ).toBe(true);
  });

  it("offers it to a person with write when the ingest workflow is missing", async () => {
    expect(await workflowUpdateOffered(MERGED, personWith("write", null))).toBe(
      true,
    );
  });

  it("does not offer it to a person without write", async () => {
    expect(await workflowUpdateOffered(MERGED, personWith("read", STALE))).toBe(
      false,
    );
  });

  it("does not offer it when the ingest workflow is current, and does not ask GitHub about the person", async () => {
    const asked = personWith("write", CURRENT);

    expect({
      offered: await workflowUpdateOffered(MERGED, asked),
      askedAboutPerson: asked.hasWrite.mock.calls.length,
    }).toEqual({ offered: false, askedAboutPerson: 0 });
  });

  it("does not offer it while the onboarding pull request has not merged, and reads nothing", async () => {
    const asked = personWith("write", null);

    expect({
      offered: await workflowUpdateOffered(
        { full_name: "acme/app", onboarding_pr_merged: false },
        asked,
      ),
      reads: asked.ingestWorkflow.mock.calls.length,
    }).toEqual({ offered: false, reads: 0 });
  });

  it("does not offer it for a repository Lore has no record of", async () => {
    expect(await workflowUpdateOffered(null, personWith("write", null))).toBe(
      false,
    );
  });

  it("does not offer it when the workflow cannot be read", async () => {
    const failing = {
      ingestWorkflow: async () => {
        throw new Error("lore-api unreachable");
      },
      hasWrite: async () => true,
    };

    expect(await workflowUpdateOffered(MERGED, failing)).toBe(false);
  });
});
