import { describe, it, expect } from "vitest";
import { ContextTemplateSchema } from "./context-template.js";

describe("ContextTemplateSchema", () => {
  it("accepts any non-empty template name and rejects an empty one", () => {
    expect({
      custom: ContextTemplateSchema.safeParse("audit-custom").success,
      builtin: ContextTemplateSchema.safeParse("default").success,
      empty: ContextTemplateSchema.safeParse("").success,
    }).toEqual({ custom: true, builtin: true, empty: false });
  });
});
