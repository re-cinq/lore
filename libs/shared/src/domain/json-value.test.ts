import { describe, it, expect } from "vitest";
import { JsonValueSchema } from "./json-value.js";

describe("JsonValueSchema", () => {
  it("accepts a nested value of strings, numbers, booleans, null, arrays and objects", () => {
    const value = {
      issue: 42,
      title: "x",
      draft: false,
      labels: ["a"],
      parent: null,
      meta: { depth: [1, { ok: true }] },
    };

    expect(JsonValueSchema.parse(value)).toEqual(value);
  });

  it("refuses undefined, a function and a Date nested in an object", () => {
    const refused = [
      undefined,
      () => 1,
      { at: new Date("2026-12-04T00:00:00Z") },
    ].map((value) => JsonValueSchema.safeParse(value).success);

    expect(refused).toEqual([false, false, false]);
  });
});
