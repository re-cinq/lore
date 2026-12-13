import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { describe, expect, it } from "vitest";
import { openPullOn } from "./open-pull-on-branch.js";

const BRANCH = "lore/implementation-loop/issue-77";

function pull(number: number, state: string): PullRef {
  return { number, state, branch: BRANCH } as PullRef;
}

describe("openPullOn", () => {
  it("answers the open pull request 12 of lore/implementation-loop/issue-77, passing over the merged 9, from the pull requests of that head alone", async () => {
    const asked: string[] = [];
    const found = await openPullOn(
      {
        listByHead: async (branch) => {
          asked.push(branch);

          return [pull(12, "open"), pull(9, "closed")];
        },
      },
      BRANCH,
    );

    expect({ number: found?.number, asked }).toEqual({
      number: 12,
      asked: [BRANCH],
    });
  });

  it("answers undefined when lore/implementation-loop/issue-77 has only the merged pull request 9", async () => {
    expect(
      await openPullOn({ listByHead: async () => [pull(9, "closed")] }, BRANCH),
    ).toBeUndefined();
  });
});
