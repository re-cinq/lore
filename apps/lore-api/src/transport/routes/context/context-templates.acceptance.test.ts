import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import {
  loadDefaultTemplates,
  loadTemplates,
} from "@re-cinq/lore-server-core/features/context/context-assembly.js";
import { Embeddings } from "@re-cinq/lore-shared";

const originalEnv = { ...process.env };

describe("GET /api/context config-only templates and unknown fallback", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    Embeddings.setInstance({
      vendor: "test",
      model: "test",
      dimensions: 768,
      configured: true,
      embed: async (texts) => texts.map(() => null),
    });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    Embeddings.reset();
    vi.restoreAllMocks();
  });

  it("falls back to default, logs a warning, and reports template default on GET /api/context for an unknown template name", async () => {
    loadDefaultTemplates();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await buildServer(() => makeContextPool() as any).inject({
      method: "GET",
      url: "/api/context?query=validate&repo=o/r&backend=lore&template=unknown-profile-xyz",
      headers: AUTH,
    });
    const warnings = warnSpy.mock.calls.map((c) => c.join(" ")).join(" ");
    const body = JSON.parse(res.payload) as Record<string, unknown>;

    expect({
      status: res.statusCode,
      warnedUnknown: warnings.includes("unknown-profile-xyz"),
      template: body.template,
      hasConventions: (body.sections as { header: string }[] | undefined)?.some(
        (s) => s.header === "Conventions",
      ),
    }).toEqual({
      status: 200,
      warnedUnknown: true,
      template: "default",
      hasConventions: true,
    });
  });

  it("selects a newly loaded YAML template on GET /api/context without modifying ContextTemplateSchema", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lore-api-tpl-"));

    writeFileSync(
      join(dir, "custom-api.yaml"),
      stringify({
        name: "custom-api",
        description: "Custom API YAML template",
        sections: [{ header: "Custom API ADRs", source: "adrs", priority: 1 }],
      }),
    );
    loadTemplates(dir);

    try {
      const res = await buildServer(() => makeContextPool() as any).inject({
        method: "GET",
        url: "/api/context?query=validate&repo=o/r&backend=lore&template=custom-api",
        headers: AUTH,
      });
      const body = JSON.parse(res.payload) as Record<string, unknown>;

      expect({
        status: res.statusCode,
        template: body.template,
        headers: (body.sections as { header: string }[] | undefined)?.map(
          (s) => s.header,
        ),
      }).toEqual({
        status: 200,
        template: "custom-api",
        headers: ["Custom API ADRs"],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("/api/context refuses a template name no YAML template could carry", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    loadDefaultTemplates();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("refuses GET /api/context with 400 for an empty template name", async () => {
    const pool = makeContextPool();
    const res = await buildServer(() => pool as any).inject({
      method: "GET",
      url: "/api/context?query=validate&repo=o/r&backend=lore&template=",
      headers: AUTH,
    });

    expect({
      status: res.statusCode,
      reads: contextReads(pool),
    }).toEqual({ status: 400, reads: [] });
  });

  it("refuses POST /api/context with 400 for a template that is not a string", async () => {
    const pool = makeContextPool();
    const res = await buildServer(() => pool as any).inject({
      method: "POST",
      url: "/api/context",
      payload: {
        query: "validate",
        repo: "o/r",
        backend: "lore",
        template: 42,
      },
      headers: AUTH,
    });

    expect({
      status: res.statusCode,
      reads: contextReads(pool),
    }).toEqual({ status: 400, reads: [] });
  });

  it("refuses POST /api/context with 400 and logs nothing for a 10,000-character template name", async () => {
    const pool = makeContextPool();
    const template = "t".repeat(10_000);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const res = await buildServer(() => pool as any).inject({
      method: "POST",
      url: "/api/context",
      payload: { query: "validate", repo: "o/r", backend: "lore", template },
      headers: AUTH,
    });
    const logged = [...warnSpy.mock.calls, ...logSpy.mock.calls]
      .map((c) => c.join(" "))
      .join(" ");

    expect({
      status: res.statusCode,
      reads: contextReads(pool),
      loggedName: logged.includes(template),
    }).toEqual({
      status: 400,
      reads: [],
      loggedName: false,
    });
  });

  it("refuses GET /api/context with 400 for a template name carrying a line break, so it cannot forge a log line", async () => {
    const pool = makeContextPool();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const res = await buildServer(() => pool as any).inject({
      method: "GET",
      url: "/api/context?query=validate&repo=o/r&backend=lore&template=x%0A%5Bcontext%5D%20assembled%20backend%3Dforged",
      headers: AUTH,
    });
    const logged = [...warnSpy.mock.calls, ...logSpy.mock.calls]
      .map((c) => c.join(" "))
      .join(" ");

    expect({
      status: res.statusCode,
      reads: contextReads(pool),
      forged: logged.includes("\n[context] assembled backend=forged"),
    }).toEqual({
      status: 400,
      reads: [],
      forged: false,
    });
  });
});

function contextReads(pool: ReturnType<typeof makePool>) {
  return pool.query.mock.calls.filter(([sql]) =>
    /org_shared\.chunks|last_ingested_at|memory\./.test(String(sql)),
  );
}

function makeContextPool() {
  const pool = makePool();

  pool.query.mockImplementation(async (sql: unknown, params?: unknown[]) => {
    const querySql = String(sql);

    if (querySql.includes("SELECT last_ingested_at")) {
      return { rows: [{ last_ingested_at: "2026-11-30T00:00:00Z" }] };
    }

    if (querySql.includes("org_shared.chunks")) {
      return { rows: matchedChunkRows(params) };
    }

    return { rows: [] };
  });

  return pool;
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
