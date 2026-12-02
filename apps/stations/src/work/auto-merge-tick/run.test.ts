import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunView } from "@re-cinq/lore-shared/floor/floor-client.js";
import { FloorRunsTruncated } from "@re-cinq/lore-shared/floor/floor-run-pages.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { InMemoryFloorRuns } from "@re-cinq/lore-shared/project/runs/runs-memory.js";
import type { AutoMergeTickDeps } from "./auto-merge-tick.js";

const list = vi.fn();
const captured: { deps?: AutoMergeTickDeps } = {};

vi.mock("@re-cinq/lore-shared/floor/floor-client.js", () => ({
  floorClient: () => ({ runs: { list } }),
  floorConfigured: () => true,
}));
vi.mock("../../outbound/project-boot.js", () => ({
  projectFor: vi.fn(),
  runsOf: async (repo: string) =>
    new FloorRuns(repo, {
      lines: new InMemoryFloorRuns().lines,
      runs: { ...new InMemoryFloorRuns().runs, list },
    }),
}));
vi.mock("../../outbound/queues.js", () => ({ settings: vi.fn() }));
vi.mock("./auto-merge-tick.js", async (original) => ({
  ...(await original<typeof import("./auto-merge-tick.js")>()),
  autoMergeTick: async (deps: AutoMergeTickDeps) => {
    captured.deps = deps;

    return "captured";
  },
}));

const { runAutoMergeTick } = await import("./run.js");

function run(id: string, url: string, finishedAt: string | null): RunView {
  return {
    id,
    createdAt: "2026-11-30T00:00:00.000Z",
    finishedAt,
    startItems: { pr_url: { kind: "value", ref: url, by: "lore" } },
    outcome: finishedAt === null ? null : "success",
  } as unknown as RunView;
}

describe("workedPulls run enumeration", () => {
  beforeEach(() => {
    list.mockReset();
    captured.deps = undefined;
  });

  it("reads every page of the loop's runs, so an open run past the newest 100 still holds its pull request", async () => {
    list
      .mockResolvedValueOnce({
        items: [
          run(
            "r1",
            "https://github.com/acme/w/pull/1",
            "2026-11-30T00:00:00.000Z",
          ),
        ],
        nextCursor: "page-2",
      })
      .mockResolvedValueOnce({
        items: [run("r101", "https://github.com/acme/w/pull/101", null)],
        nextCursor: null,
      });

    await runAutoMergeTick();
    const worked = await captured.deps!.workedPulls("acme/w");

    expect(worked.open.has("https://github.com/acme/w/pull/101")).toBe(true);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("reads only this repository's auto-merge runs, never another repository's or another line's", async () => {
    list.mockResolvedValueOnce({ items: [], nextCursor: null });

    await runAutoMergeTick();
    await captured.deps!.workedPulls("Acme/W");

    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0]![0]).toEqual({
      repo: "github.com/acme/w",
      line: "auto-merge",
    });
  });

  it("refuses when the floor errors on a later page, rather than answering the pages it read", async () => {
    list
      .mockResolvedValueOnce({
        items: [run("r1", "https://github.com/acme/w/pull/1", null)],
        nextCursor: "page-2",
      })
      .mockRejectedValueOnce(new Error("floor 503"));

    await runAutoMergeTick();

    await expect(captured.deps!.workedPulls("acme/w")).rejects.toThrow(
      "floor 503",
    );
  });

  it("refuses with FloorRunsTruncated when the floor hands back a cursor it already gave, rather than answering a partial list", async () => {
    list.mockResolvedValue({
      items: [run("r1", "https://github.com/acme/w/pull/1", null)],
      nextCursor: "page-2",
    });

    await runAutoMergeTick();

    await expect(captured.deps!.workedPulls("acme/w")).rejects.toThrow(
      FloorRunsTruncated,
    );
  });
});
