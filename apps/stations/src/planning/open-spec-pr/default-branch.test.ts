import { describe, expect, it } from "vitest";
import type { Tools } from "@re-cinq/floor-station";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { openSpecPrHandle } from "./station.js";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";

const TOOLS: Tools = {
  read: () => Promise.resolve(Buffer.from("")),
  produce: () => Promise.resolve(),
  modelCall: () => Promise.resolve(),
  start: () => Promise.reject(new Error("unexpected start")),
  signal: new AbortController().signal,
};

const PULL: PullRef = {
  repo: "re-cinq/lore",
  number: 42,
  title: "spec: spec/widget",
  branch: "spec/widget",
  state: "open",
  labels: [],
  url: "https://github.com/re-cinq/lore/pull/42",
};

describe("openSpecPrHandle default branch", () => {
  it("opens the spec PR against the repository's default branch", async () => {
    const bases: unknown[] = [];
    const handle = openSpecPrHandle({
      project: () =>
        Promise.resolve({
          repo: { defaultBranch: () => Promise.resolve("develop") },
          pulls: {
            update: () => Promise.reject(new Error("unused")),
            list: () => Promise.resolve([]),
            open: (_branch, pr) => {
              bases.push(pr.base);

              return Promise.resolve(PULL);
            },
          },
        }),
    });

    await handle(
      {
        visitId: "visit-pr",
        ...runCoordinates,
        iteration: 1,
        needs: { target: "https://github.com/re-cinq/lore@spec/widget" },
      },
      TOOLS,
    );

    expect(bases).toEqual(["develop"]);
  });
});
