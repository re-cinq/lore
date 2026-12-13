import { describe, expect, it } from "vitest";
import {
  implementationLoopMaxOpenPrs,
  isMaxOpenPrs,
  openTicketWork,
} from "./implementation-loop-max-open-prs.js";

describe("implementationLoopMaxOpenPrs", () => {
  it("returns 20 when implementation_loop.max_open_prs is absent or null", () => {
    expect([
      implementationLoopMaxOpenPrs({}),
      implementationLoopMaxOpenPrs(null),
      implementationLoopMaxOpenPrs({
        implementation_loop: { enabled: true, max_open_prs: null },
      }),
    ]).toEqual([20, 20, 20]);
  });

  it("caps open ticket pull requests at 20 when unset, accepts 50, and falls back to 20 for 101", () => {
    expect({
      unset: implementationLoopMaxOpenPrs({}),
      fifty: implementationLoopMaxOpenPrs({
        implementation_loop: { max_open_prs: 50 },
      }),
      tooMany: implementationLoopMaxOpenPrs({
        implementation_loop: { max_open_prs: 101 },
      }),
    }).toEqual({ unset: 20, fifty: 50, tooMany: 20 });
  });

  it("returns 4 when implementation_loop.max_open_prs is 4, also from a JSON string", () => {
    expect(
      implementationLoopMaxOpenPrs({
        implementation_loop: { max_open_prs: 4 },
      }),
    ).toBe(4);
    expect(
      implementationLoopMaxOpenPrs(
        '{"implementation_loop":{"max_open_prs":4}}',
      ),
    ).toBe(4);
  });

  it("returns 20 when max_open_prs is 0, 101, 2.5 or the text 3", () => {
    expect(
      [0, 101, 2.5, "3"].map((bad) =>
        implementationLoopMaxOpenPrs({
          implementation_loop: { max_open_prs: bad },
        }),
      ),
    ).toEqual([20, 20, 20, 20]);
  });
});

describe("isMaxOpenPrs", () => {
  it("accepts the whole numbers 1 to 100 and refuses 0, 101, 2.5, null and text", () => {
    expect([1, 2, 20, 21, 100].every(isMaxOpenPrs)).toBe(true);
    expect([0, 101, 2.5, "3", null].some(isMaxOpenPrs)).toBe(false);
  });
});

describe("openTicketWork", () => {
  it("counts 3 for pull requests of tickets 5 and 7 and a run of ticket 9 that has no pull request yet", () => {
    expect(openTicketWork([5, 7], [9])).toBe(3);
  });

  it("counts ticket 7 once when both its pull request and its run are open", () => {
    expect(openTicketWork([7], [7])).toBe(1);
  });

  it("counts each of 2 runs that name no issue on its own beside the pull request of ticket 7", () => {
    expect(openTicketWork([7], [null, null])).toBe(3);
  });

  it("counts 0 with no open pull request and no open run", () => {
    expect(openTicketWork([], [])).toBe(0);
  });
});
