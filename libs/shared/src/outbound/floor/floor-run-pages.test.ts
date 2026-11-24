import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunPage } from "@re-cinq/floor-client";
import {
  everyFloorRun,
  findFloorRun,
  FloorRunsTruncated,
  MAX_RUN_PAGES,
  walkFloorRuns,
  type RunLister,
} from "./floor-run-pages.js";
import { planRun } from "./recorded-plan-floor.js";

const OPEN_LOOP = { line: "implementation-loop", open: true } as const;

function runsNamed(prefix: string, count: number) {
  return Array.from({ length: count }, (_, index) =>
    planRun({ id: `${prefix}-${index + 1}` }),
  );
}

function listerOf(pages: Record<string, RunPage>) {
  const cursorsAsked: Array<string | undefined> = [];
  const lister: RunLister = {
    list: async (_filter, page) => {
      cursorsAsked.push(page?.cursor);

      return pages[page?.cursor ?? "first"] ?? { items: [], nextCursor: null };
    },
  };

  return { lister, cursorsAsked };
}

const REPEATING_PAGE_2: Record<string, RunPage> = {
  first: { items: runsNamed("a", 1), nextCursor: "page-2" },
  "page-2": { items: runsNamed("b", 1), nextCursor: "page-2" },
};

function endlessLister(until = Infinity) {
  let page = 0;
  const lister: RunLister = {
    list: async () => {
      page++;

      return {
        items: runsNamed(`p${page}`, 1),
        nextCursor: page < until ? `page-${page + 1}` : null,
      };
    },
  };

  return { lister, pagesRead: () => page };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("everyFloorRun", () => {
  it("answers all 120 runs over three pages of 50, 50 and 20", async () => {
    const [first, second, third] = [
      runsNamed("a", 50),
      runsNamed("b", 50),
      runsNamed("c", 20),
    ];
    const { lister } = listerOf({
      first: { items: first, nextCursor: "page-2" },
      "page-2": { items: second, nextCursor: "page-3" },
      "page-3": { items: third, nextCursor: null },
    });

    const runs = await everyFloorRun(lister, OPEN_LOOP);

    expect(runs).toEqual([...first, ...second, ...third]);
  });

  it("throws FloorRunsTruncated when the floor hands back cursor page-2 a second time, since the pages after it were never read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { lister } = listerOf(REPEATING_PAGE_2);

    await expect(everyFloorRun(lister, OPEN_LOOP)).rejects.toThrow(
      FloorRunsTruncated,
    );
  });

  it("stops at an empty page though it carries cursor page-3", async () => {
    const { lister, cursorsAsked } = listerOf({
      first: { items: runsNamed("a", 1), nextCursor: "page-2" },
      "page-2": { items: [], nextCursor: "page-3" },
    });

    await everyFloorRun(lister, OPEN_LOOP);

    expect(cursorsAsked).toEqual([undefined, "page-2"]);
  });

  it("asks for 100 runs a page when the limit is 100", async () => {
    const list = vi.fn(async () => ({ items: [], nextCursor: null }));

    await everyFloorRun({ list }, OPEN_LOOP, { limit: 100 });

    expect(list).toHaveBeenCalledWith(OPEN_LOOP, { limit: 100 });
  });

  it("throws FloorRunsTruncated after 100 pages rather than answering the 100 pages it read as the whole list", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { lister, pagesRead } = endlessLister();

    await expect(everyFloorRun(lister, OPEN_LOOP)).rejects.toThrow(
      FloorRunsTruncated,
    );
    expect(pagesRead()).toEqual(MAX_RUN_PAGES);
  });

  it("answers all 150 runs over 150 pages when maxPages is Infinity", async () => {
    const { lister } = endlessLister(150);

    const runs = await everyFloorRun(lister, OPEN_LOOP, {
      maxPages: Infinity,
    });

    expect(runs.map(({ id }) => id).at(-1)).toEqual("p150-1");
  });
});

describe("walkFloorRuns", () => {
  it("stops and answers truncated, with a warning, when the floor hands back cursor page-2 a second time", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { lister, cursorsAsked } = listerOf(REPEATING_PAGE_2);

    const walk = await walkFloorRuns(lister, OPEN_LOOP, () => false);

    expect({ walk, cursorsAsked }).toEqual({
      walk: { truncated: true },
      cursorsAsked: [undefined, "page-2"],
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("at cursor page-2, already followed"),
    );
  });

  it("answers truncated and says so when the floor still has a page after the 100th", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { lister } = endlessLister();

    const walk = await walkFloorRuns(lister, OPEN_LOOP, () => false);

    expect(walk).toEqual({ truncated: true });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`after ${MAX_RUN_PAGES} pages`),
    );
  });

  it("answers not truncated when the list ends on page 100", async () => {
    const { lister } = endlessLister(MAX_RUN_PAGES);

    expect(await walkFloorRuns(lister, OPEN_LOOP, () => false)).toEqual({
      truncated: false,
    });
  });
});

describe("findFloorRun", () => {
  it("finds run b-7 on page two and reads no third page", async () => {
    const { lister, cursorsAsked } = listerOf({
      first: { items: runsNamed("a", 50), nextCursor: "page-2" },
      "page-2": { items: runsNamed("b", 50), nextCursor: "page-3" },
      "page-3": { items: runsNamed("c", 50), nextCursor: null },
    });

    const run = await findFloorRun(lister, OPEN_LOOP, ({ id }) => id === "b-7");

    expect({ id: run?.id, cursorsAsked }).toEqual({
      id: "b-7",
      cursorsAsked: [undefined, "page-2"],
    });
  });

  it("answers null when no page holds the run", async () => {
    const { lister } = listerOf({
      first: { items: runsNamed("a", 2), nextCursor: null },
    });

    expect(await findFloorRun(lister, OPEN_LOOP, () => false)).toBeNull();
  });

  it("throws FloorRunsTruncated instead of answering null when the floor repeats cursor page-2 before the run turned up", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { lister } = listerOf(REPEATING_PAGE_2);

    await expect(findFloorRun(lister, OPEN_LOOP, () => false)).rejects.toThrow(
      FloorRunsTruncated,
    );
  });

  it("throws FloorRunsTruncated instead of answering null when the run is not on the first 100 of more pages", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { lister } = endlessLister();

    await expect(findFloorRun(lister, OPEN_LOOP, () => false)).rejects.toThrow(
      FloorRunsTruncated,
    );
  });
});
