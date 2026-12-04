import { describe, expect, it } from "vitest";
import {
  AssembledSectionSchema,
  AssemblyTraceSchema,
} from "./context-assembly-wire.js";
import type { AssemblyTrace } from "./context-assembly-trace.js";

const CONVENTIONS_SECTION = {
  header: "Conventions",
  source: "conventions",
  priority: 1,
  status: "ok" as const,
  allocatedBudget: 2000,
  rawTokens: 300,
  finalTokens: 300,
  truncated: false,
  included: true,
  items: [
    {
      text: "Return errors as text, never throw.",
      tokens: 9,
      source_path: "CLAUDE.md",
      score: 0.81,
    },
  ],
};

const TRACE: AssemblyTrace = {
  query: "how do we retry webhooks?",
  template: "default",
  effectiveBudget: 8000,
  crossRepo: false,
  templateSections: [
    { header: "Conventions", source: "conventions", priority: 1 },
  ],
  sections: [CONVENTIONS_SECTION],
  budget: { total: 8000, used: 300, leftover: 7700 },
  freshness: { state: "fresh", message: "" },
  embedderDegraded: false,
  timingsMs: { total: 42, perSource: { conventions: 12 } },
};

describe("AssemblyTraceSchema", () => {
  it("accepts a trace of one included Conventions section with its CLAUDE.md item", () => {
    expect(AssemblyTraceSchema.parse(TRACE)).toEqual(TRACE);
  });

  it("refuses a section whose status is pending", () => {
    const pending = {
      ...TRACE,
      sections: [{ ...CONVENTIONS_SECTION, status: "pending" }],
    };

    expect(AssemblyTraceSchema.safeParse(pending).success).toBe(false);
  });
});

describe("AssembledSectionSchema", () => {
  it("accepts a header with its tokens and refuses one without truncated", () => {
    expect([
      AssembledSectionSchema.safeParse({
        header: "Conventions",
        tokens: 300,
        truncated: false,
      }).success,
      AssembledSectionSchema.safeParse({ header: "Conventions", tokens: 300 })
        .success,
    ]).toEqual([true, false]);
  });
});
