import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { assembleContext } from "./context-assembly.js";
import { loadTemplates } from "./context-assembly-templates.js";
import { ContextTemplateSchema } from "../../../domain/context-template.js";
import type { PgPool } from "../../memory-store.js";
import { Embeddings } from "../../embeddings/embeddings.js";

describe("context assembly config-only templates and unknown fallback", () => {
  beforeEach(() => {
    Embeddings.setInstance({
      vendor: "test",
      model: "test",
      dimensions: 768,
      configured: true,
      embed: async (texts) => texts.map(() => null),
    });
  });

  afterEach(() => {
    Embeddings.reset();
    vi.restoreAllMocks();
  });

  it("loads and applies a new YAML template via loadTemplates without changing ContextTemplateSchema", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lore-custom-tpl-"));

    writeFileSync(
      join(dir, "audit-custom.yaml"),
      stringify({
        name: "audit-custom",
        description: "Custom YAML template",
        sections: [{ header: "Custom ADRs", source: "adrs", priority: 1 }],
      }),
    );
    loadTemplates(dir);

    try {
      const result = await assembleContext(
        poolWithDocAndAdr(),
        "audit decision",
        {
          templateName: "audit-custom",
          repo: "owner/repo",
          passive: true,
          debug: true,
        },
      );

      expect({
        schemaAccepted: ContextTemplateSchema.safeParse("audit-custom").success,
        traceTemplate: result.trace?.template,
        headers: result.sections.map((s) => s.header),
      }).toEqual({
        schemaAccepted: true,
        traceTemplate: "audit-custom",
        headers: ["Custom ADRs"],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falls back to default and logs a warning when assembleContext is given an unknown template name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lore-fallback-tpl-"));

    writeFileSync(
      join(dir, "default.yaml"),
      stringify({
        name: "default",
        description: "Default YAML template",
        sections: [{ header: "Conventions", source: "repo", priority: 1 }],
      }),
    );
    loadTemplates(dir);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const result = await assembleContext(
        poolWithDocAndAdr(),
        "unknown profile",
        {
          templateName: "unknown-profile-xyz",
          repo: "owner/repo",
          passive: true,
          debug: true,
        },
      );
      const warnings = warnSpy.mock.calls.map((c) => c.join(" ")).join(" ");

      expect({
        warnedUnknown: warnings.includes("unknown-profile-xyz"),
        traceTemplate: result.trace?.template,
        hasDefaultXmlAttr: result.text.includes('template="default"'),
        headers: result.sections.map((s) => s.header),
      }).toEqual({
        warnedUnknown: true,
        traceTemplate: "default",
        hasDefaultXmlAttr: true,
        headers: ["Conventions"],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function poolWithDocAndAdr(): PgPool {
  return {
    async query<T = Record<string, unknown>>(
      sql: string,
      params?: unknown[],
    ): Promise<{ rows: T[] }> {
      if (sql.includes("SELECT last_ingested_at")) {
        return {
          rows: [{ last_ingested_at: "2026-11-30T00:00:00Z" }] as T[],
        };
      }

      if (sql.includes("org_shared.chunks")) {
        return { rows: matchedChunkRows(params) as T[] };
      }

      return { rows: [] as T[] };
    },
  };
}

function matchedChunkRows(
  params: unknown[] | undefined,
): Record<string, unknown>[] {
  const types = (params?.find(Array.isArray) as string[] | undefined) ?? [];

  if (types.includes("doc")) {
    return [
      {
        content: "Always validate inputs.",
        file_path: "CLAUDE.md",
        content_type: "doc",
        score: 0.9,
      },
    ];
  }

  if (types.includes("adr")) {
    return [
      {
        content: "Use YAML templates.",
        file_path: "adrs/ADR-001.md",
        content_type: "adr",
        score: 0.85,
      },
    ];
  }

  return [];
}
