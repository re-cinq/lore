import { describe, it, expect } from "vitest";
import { forgetGoneFiles } from "./switch-gone-files.js";

function listOf(bare: string[], tree: string[]) {
  const calls: string[] = [];

  return {
    calls,
    deps: {
      bare: async () => bare,
      tree: async () => {
        calls.push("tree");

        return tree;
      },
      unlist: async (paths: readonly string[]) => {
        calls.push(`unlist ${paths.join(", ")}`);
      },
    },
  };
}

describe("the listed test files the ledger holds nothing for", () => {
  it("takes gone.test.ts off the list, which the default branch no longer has, and keeps bare.test.ts, which it has", async () => {
    const { calls, deps } = listOf(
      ["bare.test.ts", "gone.test.ts"],
      ["bare.test.ts", "src/a.ts"],
    );

    await forgetGoneFiles(deps);

    expect(calls).toEqual(["tree", "unlist gone.test.ts"]);
  });

  it("does not ask for the default branch's tree when no listed file is bare", async () => {
    const { calls, deps } = listOf([], ["a.test.ts"]);

    await forgetGoneFiles(deps);

    expect(calls).toEqual([]);
  });

  it("changes no list when the default branch has every bare file", async () => {
    const { calls, deps } = listOf(["bare.test.ts"], ["bare.test.ts"]);

    await forgetGoneFiles(deps);

    expect(calls).toEqual(["tree"]);
  });
});
