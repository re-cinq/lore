import { describe, expect, it } from "vitest";
import { passOrder, WRITES_PER_PASS, writeBudget } from "./pass-order.js";

const HOUR = 3_600_000;
const tick = (n: number) => new Date(n * HOUR + 17 * 60_000);
const names = (count: number, prefix: string) =>
  Array.from(
    { length: count },
    (_, i) => `o/${prefix}${String(i).padStart(3, "0")}`,
  );

describe("passOrder", () => {
  it("takes the repositories with no recorded workflow error first, in the order given, and those with one after them", () => {
    const order = passOrder(
      ["o/a", "o/b", "o/c", "o/d"],
      new Set(["o/a", "o/c"]),
      tick(0),
    );

    expect(order).toEqual(["o/b", "o/d", "o/a", "o/c"]);
  });

  it("starts the errored group one batch further on each hourly tick, and wraps around", () => {
    const failing = names(60, "f");
    const starts = [0, 1, 2, 3].map(
      (n) => passOrder(failing, new Set(failing), tick(n))[0],
    );

    expect({ batch: WRITES_PER_PASS, starts }).toEqual({
      batch: 25,
      starts: ["o/f000", "o/f025", "o/f050", "o/f015"],
    });
  });

  it("tries every errored repository within a bounded number of passes, however many are failing", () => {
    const failing = names(130, "f");
    const tried = new Set<string>();
    const passes = Math.ceil(failing.length / WRITES_PER_PASS) + 1;

    for (let n = 1000; n < 1000 + passes; n += 1) {
      passOrder(failing, new Set(failing), tick(n))
        .slice(0, WRITES_PER_PASS)
        .forEach((repo) => tried.add(repo));
    }

    expect(tried.size).toBe(failing.length);
  });

  it("gives two deliveries of the same tick the same order, and keeps every repository exactly once", () => {
    const repos = [...names(40, "c"), ...names(40, "f")];
    const errored = new Set(names(40, "f"));
    const first = passOrder(repos, errored, tick(7));
    const again = passOrder(
      repos,
      errored,
      new Date(tick(7).getTime() + 90_000),
    );

    expect({
      same: again.join() === first.join(),
      all: [...first].sort(),
    }).toEqual({ same: true, all: [...repos].sort() });
  });
});

describe("writeBudget", () => {
  it("allows the writes of a fixed number of repositories and names the ones it refused", () => {
    const budget = writeBudget(2);
    const allowed = ["o/a", "o/b", "o/c", "o/a", "o/d"].map((repo) =>
      budget.claim(repo),
    );

    expect({
      allowed,
      written: budget.written,
      deferred: budget.deferred,
    }).toEqual({
      allowed: [true, true, false, true, false],
      written: ["o/a", "o/b"],
      deferred: ["o/c", "o/d"],
    });
  });
});
