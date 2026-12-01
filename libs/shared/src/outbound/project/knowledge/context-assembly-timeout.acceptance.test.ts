import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { assembleContext, loadTemplates } from "./context-assembly.js";
import type { PgPool } from "../../memory-store.js";
import { Embeddings } from "../../embeddings/embeddings.js";

function poolWithFailingMemories(rejectAfterMs: number): PgPool {
  const base = poolWithStalledMemories(0);

  return {
    async query<T = Record<string, unknown>>(
      sql: string,
      params?: unknown[],
    ): Promise<{ rows: T[] }> {
      if (sql.includes("memory.")) {
        return new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error("memory store unavailable")),
            rejectAfterMs,
          ),
        );
      }

      return base.query<T>(sql, params);
    },
  };
}

async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  const pending = Symbol("pending");

  return (await Promise.race([promise, Promise.resolve(pending)])) !== pending;
}

function poolWithStalledMemories(chunkDelayMs: number): PgPool {
  return {
    async query<T = Record<string, unknown>>(
      sql: string,
      params?: unknown[],
    ): Promise<{ rows: T[] }> {
      if (sql.includes("memory.")) {
        return new Promise(() => {});
      }

      if (sql.includes("SELECT last_ingested_at")) {
        return {
          rows: [{ last_ingested_at: "2026-11-30T00:00:00Z" }] as T[],
        };
      }

      if (sql.includes("org_shared.chunks")) {
        return delayedChunkRows<T>(chunkDelayMs, params);
      }

      return { rows: [] as T[] };
    },
  };
}

async function delayedChunkRows<T>(
  chunkDelayMs: number,
  params: unknown[] | undefined,
): Promise<{ rows: T[] }> {
  if (chunkDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, chunkDelayMs));
  }

  return { rows: chunkRows(params) as T[] };
}

const CHUNK_ROW_BY_TYPE: Record<string, Record<string, unknown>> = {
  doc: {
    content: "Always validate inputs at boundaries.",
    file_path: "CLAUDE.md",
    content_type: "doc",
    score: 0.9,
  },
  adr: {
    content: "Use per-source timeouts.",
    file_path: "adrs/ADR-001.md",
    content_type: "adr",
    score: 0.85,
  },
  code: {
    content: "export function run() {}",
    file_path: "src/run.ts",
    content_type: "code",
    score: 0.8,
  },
};

function chunkRows(params: unknown[] | undefined): Record<string, unknown>[] {
  const types = (params?.find(Array.isArray) as string[] | undefined) ?? [];
  const matched = types.find((type) => type in CHUNK_ROW_BY_TYPE);

  return matched ? [CHUNK_ROW_BY_TYPE[matched]] : [];
}

function loadMultiSourceTemplate(): () => void {
  const dir = mkdtempSync(join(tmpdir(), "lore-timeout-tpl-"));

  writeFileSync(
    join(dir, "timeout-multi.yaml"),
    stringify({
      name: "timeout-multi",
      description: "Multi-source timeout acceptance template",
      sections: [
        { header: "Conventions", source: "repo", priority: 1 },
        { header: "Architecture Decisions", source: "adrs", priority: 2 },
        { header: "Relevant Code", source: "code", priority: 3 },
        { header: "Agent Memory", source: "memories", priority: 4 },
      ],
    }),
  );
  loadTemplates(dir);

  return () => rmSync(dir, { recursive: true, force: true });
}

describe("context assembly per-source timeout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Embeddings.setInstance({
      vendor: "test",
      model: "test",
      dimensions: 768,
      embed: async (texts) => texts.map(() => null),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    Embeddings.reset();
  });

  it("returns under 500ms with default deadline when one source stalls, marking it error and keeping fast sections", async () => {
    const assembly = assembleContext(
      poolWithStalledMemories(0),
      "validate inputs",
      {
        templateName: "default",
        repo: "owner/repo",
        passive: true,
        debug: true,
      },
    );

    await vi.advanceTimersByTimeAsync(499);
    expect(await isSettled(assembly)).toBe(true);

    const result = await assembly;

    expect(result.text).toContain("Always validate inputs at boundaries.");
    expect(
      result.trace?.sections.find((s) => s.source === "memories"),
    ).toMatchObject({
      status: "error",
      included: false,
    });
  });

  it("completes parallel multi-source assembly within configured sectionTimeoutMs while isolating a stalled source", async () => {
    const cleanup = loadMultiSourceTemplate();

    try {
      const assembly = assembleContext(
        poolWithStalledMemories(20),
        "validate inputs",
        {
          templateName: "timeout-multi",
          repo: "owner/repo",
          passive: true,
          debug: true,
          sectionTimeoutMs: 50,
        },
      );

      await vi.advanceTimersByTimeAsync(50);
      expect(await isSettled(assembly)).toBe(true);

      const result = await assembly;

      expect(
        result.trace?.sections.map((s) => ({
          source: s.source,
          status: s.status,
        })),
      ).toEqual([
        { source: "repo", status: "ok" },
        { source: "adrs", status: "ok" },
        { source: "code", status: "ok" },
        { source: "memories", status: "error" },
      ]);
      expect(result.trace?.timingsMs.total).toBeLessThan(500);
    } finally {
      cleanup();
    }
  });

  it("marks a source whose upstream rejects before the deadline as error while the other sections still assemble", async () => {
    const cleanup = loadMultiSourceTemplate();

    try {
      const assembly = assembleContext(
        poolWithFailingMemories(0),
        "validate inputs",
        {
          templateName: "timeout-multi",
          repo: "owner/repo",
          passive: true,
          debug: true,
          sectionTimeoutMs: 50,
        },
      );

      await vi.advanceTimersByTimeAsync(50);
      const result = await assembly;

      expect(result.text).not.toContain("memory store unavailable");
      expect(
        result.trace?.sections.map((s) => ({
          source: s.source,
          status: s.status,
        })),
      ).toEqual([
        { source: "repo", status: "ok" },
        { source: "adrs", status: "ok" },
        { source: "code", status: "ok" },
        { source: "memories", status: "error" },
      ]);
    } finally {
      cleanup();
    }
  });

  it("keeps a source that rejects after its deadline as error without an unhandled rejection", async () => {
    const cleanup = loadMultiSourceTemplate();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);

    process.on("unhandledRejection", onUnhandled);

    try {
      const assembly = assembleContext(
        poolWithFailingMemories(200),
        "validate inputs",
        {
          templateName: "timeout-multi",
          repo: "owner/repo",
          passive: true,
          debug: true,
          sectionTimeoutMs: 50,
        },
      );

      await vi.advanceTimersByTimeAsync(50);
      const result = await assembly;

      await vi.advanceTimersByTimeAsync(200);
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(
        result.trace?.sections.find((s) => s.source === "memories"),
      ).toMatchObject({ status: "error", included: false });
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      cleanup();
    }
  });
});
