import { describe, expect, it } from "vitest";
import type { LoopRun } from "../../../domain/loops/loop-sections.js";
import type { CheckRun, PullRef } from "../pulls/pull-requests-port.js";
import { readAutoMerge, type MergeReads } from "./auto-merge-read.js";

const REPO = "re-cinq/lore";
const NOW = new Date("2026-10-23T12:00:00Z");
const url = (n: number) => `https://github.com/re-cinq/lore/pull/${n}`;

const pull = (n: number, over: Partial<PullRef> = {}): PullRef => ({
  repo: REPO,
  number: n,
  title: `Change ${n}`,
  branch: `change-${n}`,
  state: "open",
  labels: [],
  url: url(n),
  headSha: `sha-${n}`,
  createdAt: "2026-10-20T12:00:00Z",
  ...over,
});

const reviewCheck = (conclusion: string): CheckRun[] => [
  { id: 1, name: "lore/code-review", status: "completed", conclusion },
];

const run = (n: number, over: Partial<LoopRun> = {}): LoopRun => ({
  id: `run-${n}`,
  subject_key: null,
  pr_url: url(n),
  status: "running",
  outcome: null,
  reason: null,
  created_at: "2026-10-23T10:00:00Z",
  pipeline: [{ node_id: "await-merge", state: "waiting" }],
  ...over,
});

function mergeReads(over: Partial<MergeReads> = {}) {
  const asked: unknown[] = [];
  const reads: MergeReads = {
    runs: async (query) => {
      asked.push(query);

      return [];
    },
    openPulls: async () => [pull(7)],
    mergedThisWeek: async () => [],
    checksOf: async (sha) => {
      asked.push(sha);

      return reviewCheck("success");
    },
    blocks: async () => [],
    settings: async () => ({ auto_merge: { enabled: true } }),
    ...over,
  };

  return { asked, reads };
}

const windowOf = (limits = {}) => ({ fullName: REPO, now: NOW, limits });

describe("readAutoMerge", () => {
  it("reads the loop's 50 newest runs and puts #7, approved on its head, in the backlog", async () => {
    const { asked, reads } = mergeReads();

    const sections = await readAutoMerge(reads, windowOf());

    expect({
      asked,
      backlog: sections.backlog.map((row) => [row.pr_number, row.state]),
    }).toEqual({
      asked: [{ line: "auto-merge", limit: 50 }, "sha-7"],
      backlog: [[7, "reviewed"]],
    });
  });

  it("reads no checks for draft #8, fork #9 or headless #10, and leaves them and #11, whose review asked for changes, out of every section", async () => {
    const { asked, reads } = mergeReads({
      openPulls: async () => [
        pull(8, { draft: true }),
        pull(9, { headRepo: "someone/lore" }),
        pull(10, { headSha: undefined }),
        pull(11),
      ],
      checksOf: async (sha) => {
        asked.push(sha);

        return reviewCheck("neutral");
      },
    });

    const sections = await readAutoMerge(reads, windowOf());

    expect({ checked: asked.slice(1), sections }).toEqual({
      checked: ["sha-11"],
      sections: {
        current: [],
        backlog: [],
        parked: [],
        awaiting_merge: [],
        recent: [],
      },
    });
  });

  it("reads no checks for #7, which the loop's run is already working, and shows it under current", async () => {
    const { asked, reads } = mergeReads({ runs: async () => [run(7)] });

    const sections = await readAutoMerge(reads, windowOf());

    expect({
      asked,
      current: sections.current.map((row) => [row.pr_number, row.state]),
    }).toEqual({ asked: [], current: [[7, "running"]] });
  });

  it("keeps #7, opened 2 hours ago and waiting at its gate, awaiting merge until 24 hours after it opened, from the repository's minimum age", async () => {
    const { reads } = mergeReads({
      openPulls: async () => [pull(7, { createdAt: "2026-10-23T10:00:00Z" })],
      runs: async () => [run(7)],
      settings: async () => ({
        auto_merge: { enabled: true, min_age_hours: 24 },
      }),
    });

    const sections = await readAutoMerge(reads, windowOf());

    expect(
      sections.awaiting_merge.map((row) => [row.state, row.blocked]),
    ).toEqual([["waiting", "merges after 2026-10-24 10:00 UTC"]]);
  });

  it("gathers 13 of 20 pull requests the loop merged this week when the page asks for 12, and 10 when it asks for none", async () => {
    const numbers = Array.from({ length: 20 }, (_, at) => 100 + at);
    const { reads } = mergeReads({
      openPulls: async () => [],
      runs: async () =>
        numbers.map((n) => run(n, { status: "finished", outcome: "success" })),
      mergedThisWeek: async () =>
        numbers.map((n) => ({
          number: n,
          title: `Change ${n}`,
          url: url(n),
          mergedAt: "2026-10-22T10:00:00Z",
        })),
    });

    const [paged, unpaged] = await Promise.all([
      readAutoMerge(reads, windowOf({ recent: 12 })),
      readAutoMerge(reads, windowOf()),
    ]);

    expect([paged.recent.length, unpaged.recent.length]).toEqual([13, 10]);
  });

  it("rejects with the code host's error when #7's checks cannot be read", async () => {
    const { reads } = mergeReads({
      checksOf: () => Promise.reject(new Error("GitHub 502")),
    });

    await expect(readAutoMerge(reads, windowOf())).rejects.toThrow(
      new Error("GitHub 502"),
    );
  });

  it("rejects with the store's error when the blocked reasons throw before reading, leaving the floor read that failed meanwhile handled", async () => {
    const floorFailed = Promise.reject(new Error("floor unavailable"));
    const { reads } = mergeReads({
      runs: () => floorFailed,
      blocks: () => {
        throw new Error("connection refused");
      },
    });

    await expect(readAutoMerge(reads, windowOf())).rejects.toThrow(
      new Error("connection refused"),
    );
  });
});
