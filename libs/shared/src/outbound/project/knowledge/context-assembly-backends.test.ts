import { describe, it, expect, vi } from "vitest";
import {
  labelledByBackend,
  utopiaAssemblyFor,
} from "./context-assembly-backends.js";

describe("utopiaAssemblyFor", () => {
  it("returns a block with no sections when Utopia cannot be read", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const assembled = utopiaAssemblyFor("deploys", { maxTokens: 4000 });

    vi.restoreAllMocks();

    expect(assembled).toEqual({
      text: [
        '<context query="deploys" template="default" budget="4000">',
        "",
        "</context>",
      ].join("\n"),
      sections: [],
      template: "default",
    });
  });

  it("falls back to default when Utopia cannot be read and templateName is unknown", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const assembled = utopiaAssemblyFor("deploys", {
      templateName: "unknown-utopia-tpl",
      maxTokens: 4000,
    });
    const warnings = warnSpy.mock.calls.map((c) => c.join(" ")).join(" ");

    vi.restoreAllMocks();

    expect({
      assembled,
      warned: warnings.includes("unknown-utopia-tpl"),
    }).toEqual({
      assembled: {
        text: [
          '<context query="deploys" template="default" budget="4000">',
          "",
          "</context>",
        ].join("\n"),
        sections: [],
        template: "default",
      },
      warned: true,
    });
  });
});

describe("labelledByBackend", () => {
  it("returns Lore's block then Utopia's, each wrapped and each section header prefixed with its backend", () => {
    const lore = {
      text: "<context>lore</context>",
      sections: [{ header: "Conventions", tokens: 40, truncated: true }],
      context_refs: { fact_ids: ["f1"], memory_ids: [] },
    };
    const utopia = {
      text: "<context>utopia</context>",
      sections: [{ header: "Conventions", tokens: 6, truncated: false }],
    };

    expect(labelledByBackend(lore, utopia)).toEqual({
      text: [
        '<backend name="lore">',
        "<context>lore</context>",
        "</backend>",
        '<backend name="utopia">',
        "<context>utopia</context>",
        "</backend>",
      ].join("\n"),
      sections: [
        { header: "lore: Conventions", tokens: 40, truncated: true },
        { header: "utopia: Conventions", tokens: 6, truncated: false },
      ],
      context_refs: { fact_ids: ["f1"], memory_ids: [] },
    });
  });
});
