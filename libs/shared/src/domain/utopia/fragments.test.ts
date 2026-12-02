import { describe, it, expect } from "vitest";
import {
  splitByKey,
  splitToFit,
  type Fragment,
  type KeyedPart,
} from "./fragments.js";
import { attribute, fitsOneItem, type StatementItem } from "./statements.js";

const partOf = (index: number, statements: number): Fragment => ({
  e: [[`part-${index}`, "Test", true]],
  s: Array.from({ length: statements }, (_, row) =>
    attribute(`part-${index}`, `field-${row}`, "x"),
  ),
});

const build = (parts: Fragment[]) => ({
  e: parts.flatMap((part) => part.e),
  s: parts.flatMap((part) => part.s),
});

describe("splitToFit", () => {
  it("packs 8 parts of 60 statements into groups of 3, 3 and 2 under the 200-statement limit", () => {
    const parts = Array.from({ length: 8 }, (_, index) => partOf(index, 60));

    expect(
      splitToFit("test:a.ts", parts, build).map((pushed) => pushed.e.length),
    ).toEqual([3, 3, 2]);
  });

  it("names the items test:a.ts, test:a.ts.2 and test:a.ts.3 in order", () => {
    const parts = Array.from({ length: 8 }, (_, index) => partOf(index, 60));

    expect(
      splitToFit("test:a.ts", parts, build).map((pushed) => pushed.externalId),
    ).toEqual(["test:a.ts", "test:a.ts.2", "test:a.ts.3"]);
  });

  it("keeps a single part that alone exceeds the limit as its own item", () => {
    const parts = [partOf(0, 10), partOf(1, 250), partOf(2, 10)];

    expect(
      splitToFit("test:a.ts", parts, build).map((pushed) => pushed.s.length),
    ).toEqual([10, 250, 10]);
  });
});

const keyedParts = (keys: number, perKey: number): KeyedPart<Fragment>[] =>
  Array.from({ length: keys * perKey }, (_, index) => ({
    keys: [
      `src/file-${Math.floor(index / perKey)}.ts`,
      `src/file-${Math.floor(index / perKey)}.ts#${index % perKey}`,
    ] as const,
    part: partOf(index, 2),
  }));

const idsOfKey = (pushed: StatementItem[], key: number, perKey: number) =>
  pushed
    .filter((pushedItem) =>
      pushedItem.e.some(([name]) => {
        const index = Number(name.replace("part-", ""));

        return Math.floor(index / perKey) === key;
      }),
    )
    .map((pushedItem) => pushedItem.externalId);

const changedIds = (before: StatementItem[], after: StatementItem[]) => {
  const bodyOf = (pushedItems: StatementItem[]) =>
    new Map(
      pushedItems.map((pushedItem) => [
        pushedItem.externalId,
        JSON.stringify(pushedItem),
      ]),
    );
  const [was, now] = [bodyOf(before), bodyOf(after)];

  return [...new Set([...was.keys(), ...now.keys()])].filter(
    (id) => was.get(id) !== now.get(id),
  );
};

describe("splitByKey", () => {
  it("keeps 30 parts of 2 statements in one item under the plain id test:a.ts", () => {
    expect(
      splitByKey("test:a.ts", keyedParts(10, 3), build).map(
        (pushed) => pushed.externalId,
      ),
    ).toEqual(["test:a.ts"]);
  });

  it("names each item of 600 parts once, the first test:a.ts, and keeps each within the push limits", () => {
    const pushed = splitByKey("test:a.ts", keyedParts(200, 3), build);
    const ids = pushed.map((pushedItem) => pushedItem.externalId);

    expect(ids[0]).toBe("test:a.ts");
    expect(new Set(ids).size).toBe(ids.length);
    expect(pushed.every(fitsOneItem)).toBe(true);
  });

  it("puts the 3 parts of each of 200 first keys in one item", () => {
    const pushed = splitByKey("test:a.ts", keyedParts(200, 3), build);
    const spread = Array.from(
      { length: 200 },
      (_, key) => idsOfKey(pushed, key, 3).length,
    );

    expect(new Set(spread)).toEqual(new Set([1]));
  });

  it("changes one item and no other when one of 600 parts is dropped", () => {
    const parts = keyedParts(200, 3);
    const before = splitByKey("test:a.ts", parts, build);
    const after = splitByKey("test:a.ts", parts.slice(1), build);

    expect(changedIds(before, after)).toHaveLength(1);
  });

  it("changes more than one item when one of 600 parts packed in order by splitToFit is dropped", () => {
    const parts = keyedParts(200, 3);
    const unkeyed = parts.map(({ part }) => part);
    const packed = changedIds(
      splitToFit("test:a.ts", unkeyed, build),
      splitToFit("test:a.ts", unkeyed.slice(1), build),
    );

    expect(packed.length).toBeGreaterThan(1);
  });

  it("keeps every id and adds test:a.ts.9 beside the plain item when a 129th first key overflows it", () => {
    const before = splitByKey("test:a.ts", keyedParts(128, 3), build);
    const after = splitByKey("test:a.ts", keyedParts(129, 3), build);

    expect(changedIds(before, after)).toEqual(["test:a.ts", "test:a.ts.9"]);
    expect(after).toHaveLength(before.length + 1);
  });

  it("splits 1,000 parts sharing one first key into items within the push limits, each id named once", () => {
    const parts = keyedParts(1, 1000);
    const pushed = splitByKey("test:a.ts", parts, build);
    const ids = pushed.map((pushedItem) => pushedItem.externalId);

    expect(pushed.every(fitsOneItem)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(pushed.flatMap((pushedItem) => pushedItem.e)).toHaveLength(1000);
  });

  it("keeps 50 parts sharing both keys in one item under the plain id test:a.ts", () => {
    const pushed = splitByKey("test:a.ts", sameKeyParts(50), build);

    expect(pushed.map((pushedItem) => pushedItem.externalId)).toEqual([
      "test:a.ts",
    ]);
    expect(pushed[0].e).toHaveLength(50);
  });

  it("divides 300 parts sharing both keys into items within the push limits, each id named once", () => {
    const pushed = splitByKey("test:a.ts", sameKeyParts(300), build);
    const ids = pushed.map((pushedItem) => pushedItem.externalId);

    expect(pushed.every(fitsOneItem)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(pushed.flatMap((pushedItem) => pushedItem.e)).toHaveLength(300);
  });
  it("keeps a part of 250 statements as an item of its own, apart from two parts of 10", () => {
    const parts = [10, 250, 10].map((statements, index) => ({
      keys: [`src/file-${index}.ts`, `src/file-${index}.ts#0`] as const,
      part: partOf(index, statements),
    }));
    const sizes = splitByKey("test:a.ts", parts, build).map(
      (pushedItem) => pushedItem.s.length,
    );

    expect(Math.max(...sizes)).toBe(250);
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(270);
  });
});

function sameKeyParts(count: number): KeyedPart<Fragment>[] {
  return Array.from({ length: count }, (_, index) => ({
    keys: ["src/same.ts", "src/same.ts#0"] as const,
    part: partOf(index, 2),
  }));
}
