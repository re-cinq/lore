import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { loadTemplates } from "@re-cinq/lore-server-core/features/context/context-assembly.js";
import {
  checkedToolHandlers,
  type ToolHandler,
} from "../shared/tool-test-helpers.js";
import { registerAssembleContextTool } from "./assemble-context.js";

let assembleContext: ToolHandler;

beforeEach(() => {
  const handlers = checkedToolHandlers(registerAssembleContextTool, "agent");

  assembleContext = handlers["lore_assemble_context"];
  vi.stubEnv("LORE_API_URL", "https://lore.example");
  vi.stubEnv("LORE_INGEST_TOKEN", "test-token");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("lore_assemble_context config-only and fallback templates", () => {
  it("accepts unknown and newly loaded YAML template names in lore_assemble_context and logs the resolved template", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lore-mcp-tpl-"));

    writeFileSync(
      join(dir, "custom-mcp-tpl.yaml"),
      stringify({
        name: "custom-mcp-tpl",
        description: "Custom MCP YAML template",
        sections: [{ header: "Custom MCP", source: "adrs", priority: 1 }],
      }),
    );
    loadTemplates(dir);

    const fetchMock = vi.fn(async (input: string | URL) => {
      const requested = new URL(String(input)).searchParams.get("template");
      const isCustom = requested === "custom-mcp-tpl";

      return {
        ok: true,
        json: async () => ({
          text: `<context>${isCustom ? "custom" : "default"}</context>`,
          sections: [
            {
              header: isCustom ? "Custom MCP" : "Conventions",
              tokens: 50,
              truncated: false,
            },
          ],
          template: isCustom ? "custom-mcp-tpl" : "default",
        }),
      };
    });

    vi.stubGlobal("fetch", fetchMock);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const unknownRes = await assembleContext({
        query: "auth-middleware",
        template: "unknown-mcp-tpl",
        repo: "owner/repo",
      });
      const customRes = await assembleContext({
        query: "auth-middleware",
        template: "custom-mcp-tpl",
        repo: "owner/repo",
      });
      const logged = errorSpy.mock.calls.map((c) => c.join(" ")).join(" ");

      expect({
        unknownText: unknownRes.content[0].text,
        customText: customRes.content[0].text,
        requestedTemplates: fetchMock.mock.calls.map((c) =>
          new URL(String(c[0])).searchParams.get("template"),
        ),
      }).toEqual({
        unknownText: "<context>default</context>",
        customText: "<context>custom</context>",
        requestedTemplates: ["unknown-mcp-tpl", "custom-mcp-tpl"],
      });
      expect(logged).toMatch(/template: default/);
      expect(logged).toMatch(/template: custom-mcp-tpl/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("lore_assemble_context refuses a template name no YAML template could carry", () => {
  it("refuses an empty, a 10,000-character and a line-breaking template name before calling /api/context", async () => {
    const fetchMock = vi.fn();

    vi.stubGlobal("fetch", fetchMock);
    const refused = await Promise.all(
      ["", "t".repeat(10_000), "x\n[lore] lore_assemble_context: forged"].map(
        (template) =>
          assembleContext({ query: "q", template, repo: "owner/repo" }).then(
            () => false,
            () => true,
          ),
      ),
    );

    expect({ refused, fetched: fetchMock.mock.calls.length }).toEqual({
      refused: [true, true, true],
      fetched: 0,
    });
  });
});
