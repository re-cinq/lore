import { describe, it, expect } from "vitest";
import {
  detectSubject,
  planSubject,
  ingestSubject,
  reviewSubject,
  backlogSubject,
  implementationLoopBranch,
  issueOfImplementationLoopBranch,
} from "./subject-keys.js";

describe("subject keys", () => {
  it("planSubject spells a plan as plan:<id>", () => {
    expect(planSubject("02abbd59-b4af-45ab-99f3-b4e86fb672f7")).toBe(
      "plan:02abbd59-b4af-45ab-99f3-b4e86fb672f7",
    );
  });

  it("detectSubject is one run per blueprint per repo", () => {
    expect(detectSubject("spec-drift", "re-cinq/lore")).toBe(
      "detect:spec-drift:re-cinq/lore",
    );
  });

  it("reviewSubject is one review per PR", () => {
    expect(reviewSubject(1406)).toBe("review:pr-1406");
  });

  it("ingestSubject without a chunk is one run per kind and ref", () => {
    expect(ingestSubject("specs", "abc123")).toBe("ingest:specs:abc123");
  });

  it("ingestSubject carries the chunk, so sibling chunks are not duplicates (regression 2026-07-31)", () => {
    expect(ingestSubject("test-report", "abc123", "4711")).not.toBe(
      ingestSubject("test-report", "abc123", "4712"),
    );
  });

  it("a plan subject never collides with another subject family", () => {
    const keys = [
      planSubject("1406"),
      detectSubject("spec-drift", "1406"),
      reviewSubject(1406),
      ingestSubject("specs", "1406"),
    ];

    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("backlogSubject", () => {
  it("is the constant backlog key — the repo is the index's other half", () => {
    expect(backlogSubject()).toBe("backlog");
  });
});

describe("implementationLoopBranch", () => {
  it("names the branch after the issue, not the task", () => {
    expect(implementationLoopBranch(1406)).toBe(
      "lore/implementation-loop/issue-1406",
    );
  });

  it("is the same branch across two picks of one issue, since the issue not the task is identity", () => {
    expect(implementationLoopBranch(1406)).toBe(implementationLoopBranch(1406));
  });
});

describe("issueOfImplementationLoopBranch", () => {
  it("reads issue 1406 from the branch lore/implementation-loop/issue-1406", () => {
    expect(
      issueOfImplementationLoopBranch(implementationLoopBranch(1406)),
    ).toBe(1406);
  });

  it("reads no issue from main, a feature branch, a ticket branch with a suffix or one with no number", () => {
    expect(
      [
        "main",
        "feat/issue-7",
        "lore/implementation-loop/issue-7-fix",
        "lore/implementation-loop/issue-",
      ].map(issueOfImplementationLoopBranch),
    ).toEqual([null, null, null, null]);
  });
});
