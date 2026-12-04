import { describe, expect, it } from "vitest";
import { FloorItemSchema, FloorRunViewSchema } from "./floor-run-view.js";
import { FLOOR_RUN } from "./floor-run.fixtures.js";

describe("FloorRunViewSchema", () => {
  it("accepts a code-review run with its git and value start items", () => {
    expect(FloorRunViewSchema.parse(FLOOR_RUN)).toEqual(FLOOR_RUN);
  });

  it("refuses a run without its lineHash", () => {
    const { lineHash: _lineHash, ...withoutHash } = FLOOR_RUN;

    expect(FloorRunViewSchema.safeParse(withoutHash).success).toBe(false);
  });
});

describe("FloorItemSchema", () => {
  it("accepts a git item with its sha and refuses an item of kind blob", () => {
    expect([
      FloorItemSchema.safeParse({
        kind: "git",
        ref: "github.com/re-cinq/lore@main",
        by: "lore",
        sha: "a1b2c3d",
      }).success,
      FloorItemSchema.safeParse({ kind: "blob", ref: "x", by: "lore" }).success,
    ]).toEqual([true, false]);
  });
});
