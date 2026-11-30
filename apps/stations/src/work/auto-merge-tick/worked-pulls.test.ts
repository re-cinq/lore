import { describe, expect, it } from "vitest";
import type { RunView } from "@re-cinq/lore-shared/floor/floor-client.js";
import { headKey } from "./auto-merge-tick.js";
import { workedPullsOf } from "./worked-pulls.js";

const URL_5 = "https://github.com/acme/widgets/pull/5";

const run = (
  id: string,
  over: Partial<RunView> & { url?: string; sha?: string } = {},
): RunView => ({
  id,
  lineId: "auto-merge",
  lineHash: "h",
  repo: "github.com/acme/widgets",
  subjectKey: null,
  startItems: {
    ...(over.url === undefined
      ? {}
      : { pr_url: { kind: "value", ref: over.url } }),
    ...(over.sha === undefined
      ? {}
      : { head_sha: { kind: "value", ref: over.sha } }),
  } as RunView["startItems"],
  outcome: "success",
  reason: null,
  createdAt: "2026-11-30T10:00:00.000Z",
  finishedAt: "2026-11-30T10:05:00.000Z",
  ...over,
});

const shape = (runs: RunView[]) => {
  const worked = workedPullsOf(runs);

  return { open: [...worked.open], settled: [...worked.settled] };
};

describe("workedPullsOf", () => {
  it("holds the pull request of an open run, and no settled run for its head", () => {
    expect(
      shape([run("r1", { url: URL_5, sha: "abc", finishedAt: null })]),
    ).toEqual({ open: [URL_5], settled: [] });
  });

  it("names a settled run by the head it was started on, with when it ended", () => {
    expect(shape([run("r1", { url: URL_5, sha: "abc" })])).toEqual({
      open: [],
      settled: [
        [
          headKey(URL_5, "abc"),
          { id: "r1", finishedAt: "2026-11-30T10:05:00.000Z" },
        ],
      ],
    });
  });

  it("keeps the run created last of two settled on one head, whatever order the floor lists them in", () => {
    const older = run("old", { url: URL_5, sha: "abc" });
    const newer = run("new", {
      url: URL_5,
      sha: "abc",
      createdAt: "2026-11-30T11:00:00.000Z",
      finishedAt: "2026-11-30T11:02:00.000Z",
    });

    expect(
      [
        [older, newer],
        [newer, older],
      ].map((runs) => workedPullsOf(runs).settled.get(headKey(URL_5, "abc"))),
    ).toEqual([
      { id: "new", finishedAt: "2026-11-30T11:02:00.000Z" },
      { id: "new", finishedAt: "2026-11-30T11:02:00.000Z" },
    ]);
  });

  it("ignores a run that names no pull request", () => {
    expect(shape([run("r1", { sha: "abc" })])).toEqual({
      open: [],
      settled: [],
    });
  });
});
