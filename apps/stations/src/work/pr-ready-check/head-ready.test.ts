import type { Project } from "@re-cinq/lore-shared";
import { describe, expect, it } from "vitest";
import { headReadReads, headReadyOf } from "./head-ready.js";

function countingProject(reads: string[]): Project {
  return {
    pulls: {
      listCommits: async (number: number) => {
        reads.push(`commits ${number}`);

        return [
          {
            sha: `sha-${number}`,
            message: "Fix",
            date: "2026-12-13T10:00:00Z",
          },
        ];
      },
      listChecks: async () => [],
      ciConclusion: async () => {
        reads.push("ci of main");

        return "none";
      },
      listReviews: async () => [],
      listComments: async () => [],
      listReviewThreads: async () => [],
    },
    repo: {
      defaultBranch: async () => {
        reads.push("default branch");

        return "main";
      },
    },
  } as unknown as Project;
}

describe("headReadyOf", () => {
  it("judges acme/widgets#12 and #13 ready with no checks on a repository that never ran any, asking for its default branch and that branch's CI once across both", async () => {
    const reads: string[] = [];
    const project = countingProject(reads);
    const sweep = headReadReads(async () => project);

    const ready = [
      await headReadyOf("acme/widgets", 12, sweep),
      await headReadyOf("acme/widgets", 13, sweep),
    ];

    expect({ ready, reads: reads.sort() }).toEqual({
      ready: [true, true],
      reads: ["ci of main", "commits 12", "commits 13", "default branch"],
    });
  });
});
