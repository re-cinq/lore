import { describe, it, expect } from "vitest";
import { reviewBelowWriteOn } from "./review-below-write.js";
import { RepoSettingsSchema } from "../models/repo-settings.js";

describe("reviewBelowWriteOn", () => {
  it("is on only for the literal true, as an object or as JSON text", () => {
    expect({
      objectTrue: reviewBelowWriteOn({ review_below_write: true }),
      jsonTrue: reviewBelowWriteOn('{"review_below_write":true}'),
      empty: reviewBelowWriteOn({}),
      nullSettings: reviewBelowWriteOn(null),
      objectFalse: reviewBelowWriteOn({ review_below_write: false }),
      stringTrue: reviewBelowWriteOn({ review_below_write: "true" }),
    }).toEqual({
      objectTrue: true,
      jsonTrue: true,
      empty: false,
      nullSettings: false,
      objectFalse: false,
      stringTrue: false,
    });
  });

  it("is kept by RepoSettingsSchema", () => {
    expect(
      RepoSettingsSchema.parse({ review_below_write: true }).review_below_write,
    ).toBe(true);
  });
});
