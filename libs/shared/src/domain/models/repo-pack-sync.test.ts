import { describe, expect, it } from "vitest";
import { RepoPackSyncSchema } from "./repo-pack-sync.js";

describe("RepoPackSyncSchema", () => {
  it("gives an agent entry stored without a path the path null", () => {
    const stored = {
      repo: "acme/widgets",
      commit: "9a7b72d",
      belowVersion: "35c9e97:none",
      appliedAt: new Date("2026-12-09T10:00:00Z"),
      agents: [{ name: "reviewer", source: "override" }],
      skills: [],
      lines: [],
      refusedFiles: [],
      error: null,
      errorAt: null,
    };

    expect(RepoPackSyncSchema.parse(stored)).toEqual({
      ...stored,
      agents: [{ name: "reviewer", source: "override", path: null }],
    });
  });
});
