import { describe, it, expect } from "vitest";
import { EvidenceMemo } from "./evidence-memo.js";

function counted(answer: string): {
  load: () => Promise<string>;
  loads: number;
} {
  const counter = {
    loads: 0,
    load: async () => {
      counter.loads += 1;

      return answer;
    },
  };

  return counter;
}

describe("EvidenceMemo", () => {
  it("loads main's read once for two callers asking for report 7 at the same time", async () => {
    const memo = new EvidenceMemo<string>();
    const first = counted("report 7");

    const answers = await Promise.all([
      memo.read("o/r main", "7", first.load),
      memo.read("o/r main", "7", first.load),
    ]);

    expect(answers).toEqual(["report 7", "report 7"]);
    expect(first.loads).toBe(1);
  });

  it("loads again once main's newest report is 8, not 7", async () => {
    const memo = new EvidenceMemo<string>();
    const seven = counted("report 7");
    const eight = counted("report 8");

    await memo.read("o/r main", "7", seven.load);

    expect(await memo.read("o/r main", "8", eight.load)).toBe("report 8");
    expect(await memo.read("o/r main", "8", eight.load)).toBe("report 8");
    expect(eight.loads).toBe(1);
  });

  it("does not keep a read that failed: the next caller loads again", async () => {
    const memo = new EvidenceMemo<string>();
    const again = counted("report 7");

    await expect(
      memo.read("o/r main", "7", () =>
        Promise.reject(new Error("no database")),
      ),
    ).rejects.toThrow("no database");

    expect(await memo.read("o/r main", "7", again.load)).toBe("report 7");
    expect(again.loads).toBe(1);
  });

  it("keeps the two branches used last of three when its limit is 2", async () => {
    const memo = new EvidenceMemo<string>(2);
    const a = counted("a");
    const b = counted("b");
    const c = counted("c");

    await memo.read("a", "1", a.load);
    await memo.read("b", "1", b.load);
    await memo.read("a", "1", a.load);
    await memo.read("c", "1", c.load);
    await memo.read("a", "1", a.load);
    await memo.read("b", "1", b.load);

    expect([a.loads, b.loads, c.loads]).toEqual([1, 2, 1]);
  });

  it("keeps the eight branches used last of nine by default", async () => {
    const memo = new EvidenceMemo<string>();
    const names = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
    const loaders = names.map((name) => counted(name));
    const read = (branch: number) =>
      memo.read(names[branch], "1", loaders[branch].load);

    for (const branch of names.keys()) {
      await read(branch);
    }
    await read(8);
    await read(1);
    await read(0);

    expect(loaders.map((loader) => loader.loads)).toEqual([
      2, 1, 1, 1, 1, 1, 1, 1, 1,
    ]);
  });
});
