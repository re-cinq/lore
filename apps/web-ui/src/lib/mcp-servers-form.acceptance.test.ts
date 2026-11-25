import { describe, it, expect } from "vitest";
import { draftOf, serversOf } from "./mcp-servers-form";

describe("mcp-servers-form visit_token preservation (FR-013)", () => {
  it("preserves visit_token when loading an MCP server into a draft and converting it back for save", () => {
    const lore = {
      name: "lore",
      transport: "http" as const,
      url: "https://lore.test/mcp",
      visit_token: {
        audience: "lore",
        scopes: ["context:read", "context:write"],
      },
    };
    const edited = {
      ...draftOf(lore),
      url: "https://lore-next.test/mcp",
    };

    expect(serversOf([edited])).toEqual([
      { ...lore, url: "https://lore-next.test/mcp" },
    ]);
  });
});
