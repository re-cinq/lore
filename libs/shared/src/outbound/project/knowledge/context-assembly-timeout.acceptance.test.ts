import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Embeddings } from "../../embeddings/embeddings.js";
import { FakeEmbeddingProvider } from "../../embeddings/fake-embedding-provider.js";
import type { PgPool } from "../../memory-store.js";
import { emptyAssembledRefs } from "./context-assembly-items.js";
import {
  annotate,
  assemblyRun,
  fetchSections,
  packedAssembly,
  traceInput,
} from "./context-assembly-pipeline.js";
import type { FetchResult } from "./context-assembly-types.js";
import { assembleContext, loadTemplates } from "./context-assembly.js";

const pendingTimers: ReturnType<typeof setTimeout>[] = [];

describe("context assembly per-source retrieval deadline", () => {
  beforeAll(() => {
    loadTemplates(
      join(import.meta.dirname, "../../../../../server-core/templates"),
    );
  });

  beforeEach(() => {
    Embeddings.setInstance(new FakeEmbeddingProvider(() => null));
  });

  afterEach(() => {
    Embeddings.reset();

    while (pendingTimers.length > 0) {
      const timerId = pendingTimers.pop();

      if (timerId !== undefined) {
        clearTimeout(timerId);
      }
    }
  });

  it("records status timeout and omitReason source timed out when a section reader stalls past sectionTimeoutMs", async () => {
    const run = assemblyRun("per-source timeout trace", {
      templateName: "default",
      sectionTimeoutMs: 30,
    });
    const fetchedSections = await fetchSections(run, (section) => {
      if (section.source === "adrs") {
        return delayedValue<FetchResult>(200, { sources: [], status: "empty" });
      }

      if (section.source === "repo") {
        return Promise.resolve({
          sources: [
            {
              text: "Use strict TypeScript.",
              tokens: 4,
              source_path: "CLAUDE.md",
              content_type: "doc",
            },
          ],
          status: "ok",
        });
      }

      return Promise.resolve({ sources: [], status: "empty" });
    });
    const assembled = packedAssembly(run, fetchedSections, { warning: "" });
    const traced = annotate(
      assembled.result,
      traceInput(run, assembled, {
        freshness: { state: "fresh", warning: "" },
        embedderDegraded: false,
      }),
      emptyAssembledRefs,
    );
    const adrSection = traced.trace?.sections.find(
      (section) => section.source === "adrs",
    );

    expect(adrSection).toMatchObject({
      status: "timeout",
      included: false,
      omitReason: "source timed out",
    });
    expect(traced.text).toContain("Use strict TypeScript.");
  });

  it("completes parallel multi-source assembleContext under 500ms when one source stalls past sectionTimeoutMs", async () => {
    const queryPool = createStallingPool();
    const raceOutcome = await Promise.race([
      assembleContext(queryPool, "context assembly timeout", {
        templateName: "default",
        repo: "owner/repo",
        debug: true,
        sectionTimeoutMs: 40,
      }),
      delayedValue<"exceeded-500ms">(450, "exceeded-500ms"),
    ]);

    expect(raceOutcome).toMatchObject({
      text: expect.stringContaining("Keep functions small and focused."),
    });
    expect(
      typeof raceOutcome === "string"
        ? raceOutcome
        : raceOutcome.trace?.sections.find(
            (section) => section.source === "adrs",
          ),
    ).toMatchObject({
      status: "timeout",
      included: false,
      omitReason: "source timed out",
    });
  });
});

describe("context assembly per-source deadline refuses bad input and upstream failures", () => {
  beforeAll(() => {
    loadTemplates(
      join(import.meta.dirname, "../../../../../server-core/templates"),
    );
  });

  afterEach(() => {
    while (pendingTimers.length > 0) {
      const timerId = pendingTimers.pop();

      if (timerId !== undefined) {
        clearTimeout(timerId);
      }
    }
  });

  it.each([0, -5, Number.NaN])(
    "does not time out a source when sectionTimeoutMs is %s (not a positive deadline)",
    async (sectionTimeoutMs) => {
      const statuses = await repoStatusWith(sectionTimeoutMs, () =>
        delayedValue<FetchResult>(40, okRepoResult()),
      );

      expect(statuses).toBe("ok");
    },
  );

  it("does not time out every source after 1ms when sectionTimeoutMs exceeds the timer range", async () => {
    const statuses = await repoStatusWith(Number.POSITIVE_INFINITY, () =>
      delayedValue<FetchResult>(40, okRepoResult()),
    );

    expect(statuses).toBe("ok");
  });

  it("reports a source that rejects before the deadline as error, not timeout", async () => {
    const statuses = await repoStatusWith(200, () =>
      Promise.reject(new Error("upstream down")),
    );

    expect(statuses).toBe("error");
  });

  it("reports a source that throws synchronously under a deadline as error", async () => {
    const statuses = await repoStatusWith(200, () => {
      throw new Error("reader exploded");
    });

    expect(statuses).toBe("error");
  });
});

async function repoStatusWith(
  sectionTimeoutMs: number,
  readRepo: () => Promise<FetchResult>,
): Promise<string | undefined> {
  const run = assemblyRun("deadline refusal", {
    templateName: "default",
    sectionTimeoutMs,
  });
  const fetched = await fetchSections(run, (section) =>
    section.source === "repo"
      ? readRepo()
      : Promise.resolve({ sources: [], status: "empty" }),
  );

  return fetched.find((entry) => entry.section.source === "repo")?.res.status;
}

function okRepoResult(): FetchResult {
  return {
    sources: [
      {
        text: "Use strict TypeScript.",
        tokens: 4,
        source_path: "CLAUDE.md",
        content_type: "doc",
      },
    ],
    status: "ok",
  };
}

function createStallingPool(): PgPool {
  return {
    query<T = Record<string, unknown>>(
      sql: string,
      params?: unknown[],
    ): Promise<{ rows: T[] }> {
      return routePoolQuery<T>(sql, params);
    },
  };
}

function routePoolQuery<T>(
  sql: string,
  params?: unknown[],
): Promise<{ rows: T[] }> {
  if (sql.includes("FROM lore.repos")) {
    return Promise.resolve({ rows: repoMetadataRows() as T[] });
  }

  const contentTypes = Array.isArray(params?.[2]) ? params[2] : [];

  if (contentTypes.includes("adr")) {
    return delayedValue(2000, { rows: [] as T[] });
  }

  if (contentTypes.includes("doc")) {
    return Promise.resolve({ rows: docChunkRows() as T[] });
  }

  return Promise.resolve({ rows: [] as T[] });
}

function repoMetadataRows() {
  return [
    {
      last_ingested_at: "2026-12-01T00:00:00.000Z",
      team: null,
      settings: null,
    },
  ];
}

function docChunkRows() {
  return [
    {
      content: "Keep functions small and focused.",
      file_path: "CLAUDE.md",
      content_type: "doc",
      score: 0.9,
      ingested_at: "2026-12-01T00:00:00.000Z",
    },
  ];
}

function delayedValue<T>(delayMs: number, outcome: T): Promise<T> {
  return new Promise((resolve) => {
    const timerId = setTimeout(() => {
      resolve(outcome);
    }, delayMs);

    pendingTimers.push(timerId);
  });
}
