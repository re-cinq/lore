import { describe, expectTypeOf, it } from "vitest";
import {
  eventLine,
  isAttributedLine,
  parsePullRequestUrl,
  parseReviewVerdict,
  resultTextFromOutput,
  type AttributedLine,
} from "./index.js";

describe("the station helpers' types", () => {
  it("pins each helper's arguments and answer", () => {
    expectTypeOf(resultTextFromOutput).toEqualTypeOf<
      (output: string) => string
    >();
    expectTypeOf(eventLine).toEqualTypeOf<(message: string) => string>();
    expectTypeOf(parseReviewVerdict).toEqualTypeOf<
      (output?: string) => "success" | "changes_requested" | null
    >();
    expectTypeOf(parsePullRequestUrl).toEqualTypeOf<
      (url: string, host?: string) => { repo: string; prNumber: number }
    >();
    expectTypeOf(isAttributedLine).guards.toEqualTypeOf<AttributedLine>();
  });
});
