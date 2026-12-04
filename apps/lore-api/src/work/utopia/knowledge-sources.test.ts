import { describe, it, expect } from "vitest";
import type { Pool } from "pg";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { utopiaSourceLocator } from "./knowledge-sources.js";

const REPO = "re-cinq/lore";
const ENV = { GITHUB_ORG: "re-cinq" };

interface Rows {
  settings?: Record<string, unknown>;
  kinds?: Record<string, string>;
  memories?: Record<string, { id: string; kbId: string }>;
}

function poolWith(rows: Rows, asked: string[] = []) {
  const pool = makePool();

  pool.query.mockImplementation(async (sql: string, params: string[]) => {
    asked.push(sql);

    return { rows: answerFor(rows, sql, params) };
  });

  return pool as unknown as Pool;
}

function answerFor(rows: Rows, sql: string, [first, second]: string[]) {
  const byTable: [string, unknown[]][] = [
    ["lore.repos", settingsRows(rows)],
    ["utopia_kind_sources", kindRows(rows, second)],
  ];

  return (
    byTable.find(([table]) => sql.includes(table))?.[1] ??
    memoryRows(rows, `${first}:${second}`)
  );
}

function settingsRows(rows: Rows): unknown[] {
  return rows.settings ? [{ settings: rows.settings }] : [];
}

function kindRows(rows: Rows, kind: string): unknown[] {
  const id = rows.kinds?.[kind];

  return id ? [{ id, kbId: "kb-elsewhere" }] : [];
}

function memoryRows(rows: Rows, key: string): unknown[] {
  const memory = rows.memories?.[key];

  return memory ? [memory] : [];
}

const MIRRORED: Rows = {
  settings: { utopia: { kb_id: "kb-1", docs_source_id: "docs-1" } },
  kinds: { "test-coverage": "cov-1", "git-history": "hist-1", issues: "iss-1" },
};

describe("utopiaSourceLocator", () => {
  it("finds docs-1, cov-1, hist-1 and iss-1 of re-cinq/lore, all in the knowledge base kb-1 settings.utopia names", async () => {
    const locate = utopiaSourceLocator(poolWith(MIRRORED), ENV);
    const scope = { repo: REPO };

    expect(
      await Promise.all(
        (["docs", "coverage", "history", "issues"] as const).map((kind) =>
          locate(scope, kind),
        ),
      ),
    ).toEqual([
      { kbId: "kb-1", sourceId: "docs-1" },
      { kbId: "kb-1", sourceId: "cov-1" },
      { kbId: "kb-1", sourceId: "hist-1" },
      { kbId: "kb-1", sourceId: "iss-1" },
    ]);
  });

  it("finds the issues source iss-1 of a repo whose settings name kb-1 but no docs source yet, and no docs", async () => {
    const locate = utopiaSourceLocator(
      poolWith({ ...MIRRORED, settings: { utopia: { kb_id: "kb-1" } } }),
      ENV,
    );

    expect({
      issues: await locate({ repo: REPO }, "issues"),
      docs: await locate({ repo: REPO }, "docs"),
    }).toEqual({ issues: { kbId: "kb-1", sourceId: "iss-1" }, docs: null });
  });

  it("finds no kind of a repo whose settings name no knowledge base", async () => {
    const locate = utopiaSourceLocator(
      poolWith({ kinds: MIRRORED.kinds }),
      ENV,
    );

    expect(await locate({ repo: REPO }, "coverage")).toBeNull();
  });

  it("rejects with the database's error when re-cinq/lore's settings cannot be read, instead of finding no kind", async () => {
    const pool = makePool();

    pool.query.mockRejectedValue(new Error("connection terminated"));

    await expect(
      utopiaSourceLocator(pool as unknown as Pool, ENV)(
        { repo: REPO },
        "issues",
      ),
    ).rejects.toThrow("connection terminated");
  });

  it("reads re-cinq/lore's settings once for four kinds, and its kind-source rows without their push keys", async () => {
    const asked: string[] = [];
    const locate = utopiaSourceLocator(poolWith(MIRRORED, asked), ENV);

    await Promise.all(
      (["docs", "coverage", "history", "issues"] as const).map((kind) =>
        locate({ repo: REPO }, kind),
      ),
    );

    expect({
      settingsReads: asked.filter((sql) => sql.includes("lore.repos")).length,
      kindReads: asked.filter((sql) => sql.includes("utopia_kind_sources")),
    }).toEqual({
      settingsReads: 1,
      kindReads: [
        expect.not.stringContaining("source_key"),
        expect.not.stringContaining("source_key"),
        expect.not.stringContaining("source_key"),
      ],
    });
  });

  it("reads re-cinq/lore's coverage source row once however often one request locates it", async () => {
    const asked: string[] = [];
    const locate = utopiaSourceLocator(poolWith(MIRRORED, asked), ENV);

    for (const _ of [1, 2, 3]) {
      await locate({ repo: REPO }, "coverage");
    }

    expect(
      asked.filter((sql) => sql.includes("utopia_kind_sources")).length,
    ).toBe(1);
  });

  it("keeps a failed settings read of re-cinq/lore for the request, so docs and issues see one error from one query", async () => {
    const pool = makePool();

    pool.query.mockRejectedValueOnce(new Error("connection terminated"));
    pool.query.mockResolvedValue({ rows: [] });
    const locate = utopiaSourceLocator(pool as unknown as Pool, ENV);

    const answers = await Promise.allSettled([
      locate({ repo: REPO }, "docs"),
      locate({ repo: REPO }, "issues"),
    ]);

    expect({
      reasons: answers.map((answer) =>
        answer.status === "rejected" ? String(answer.reason) : "found",
      ),
      queries: pool.query.mock.calls.length,
    }).toEqual({
      reasons: ["Error: connection terminated", "Error: connection terminated"],
      queries: 1,
    });
  });

  it("finds the org's memories in the re-cinq/memory base and the repo's in its own", async () => {
    const locate = utopiaSourceLocator(
      poolWith({
        memories: {
          "re-cinq/memory:memories": { id: "mem-org", kbId: "kb-org" },
          "re-cinq/lore:episodes": { id: "epi-repo", kbId: "kb-repo" },
        },
      }),
      ENV,
    );

    expect({
      org: await locate({ org: true }, "memories"),
      repo: await locate({ repo: REPO }, "episodes"),
    }).toEqual({
      org: { kbId: "kb-org", sourceId: "mem-org" },
      repo: { kbId: "kb-repo", sourceId: "epi-repo" },
    });
  });

  it("finds no org memories on a deployment that names no GITHUB_ORG, and no repo kind for the org", async () => {
    const locate = utopiaSourceLocator(poolWith(MIRRORED), {});

    expect({
      memories: await locate({ org: true }, "memories"),
      docs: await locate({ org: true }, "docs"),
    }).toEqual({ memories: null, docs: null });
  });
});
