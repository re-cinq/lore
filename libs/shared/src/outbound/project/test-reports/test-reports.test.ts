import { describe, it, expect } from "vitest";
import { InMemoryTestReports } from "./test-reports-memory.js";
import { PgTestReports } from "./test-reports-pg.js";
import type { NewTestReport } from "./test-reports-port.js";
import type { PgPool } from "../../memory-store.js";

function report(overrides: Partial<NewTestReport> = {}): NewTestReport {
  return {
    repo: "o/r",
    commit: "abc123",
    branch: "lore/ticket-7",
    tests: [{ id: "a.test.ts::adds", name: "adds", file: "a.test.ts" }],
    outcomes: { "a.test.ts::adds": true },
    ...overrides,
  };
}

function ticking(): () => Date {
  let tick = 0;

  return () => new Date(1_700_000_000_000 + tick++ * 1000);
}

describe("InMemoryTestReports upsertLatest", () => {
  it("replaces the row for the same repo and commit instead of adding a second one", async () => {
    const store = new InMemoryTestReports({ now: ticking() });

    await store.upsertLatest(
      report({ outcomes: { "a.test.ts::adds": false } }),
    );
    const replaced = await store.upsertLatest(report());

    expect(store.rows).toEqual([replaced]);
    expect(replaced.outcomes).toEqual({ "a.test.ts::adds": true });
  });

  it("keeps rows for different commits apart", async () => {
    const store = new InMemoryTestReports({ now: ticking() });

    await store.upsertLatest(report({ commit: "one" }));
    await store.upsertLatest(report({ commit: "two" }));

    expect(store.rows.map((row) => row.commit)).toEqual(["one", "two"]);
  });
});

describe("InMemoryTestReports latestForBranch", () => {
  it("picks the most recently received report on the branch", async () => {
    const store = new InMemoryTestReports({ now: ticking() });

    await store.upsertLatest(report({ commit: "older" }));
    await store.upsertLatest(report({ commit: "newer" }));
    await store.upsertLatest(report({ commit: "elsewhere", branch: "main" }));

    expect(await store.latestForBranch("o/r", "lore/ticket-7")).toMatchObject({
      commit: "newer",
    });
  });

  it("returns null when CI posted nothing for the branch", async () => {
    const store = new InMemoryTestReports();

    expect(await store.latestForBranch("o/r", "lore/ticket-7")).toBeNull();
  });
});

describe("InMemoryTestReports forCommit", () => {
  it("returns the exact commit's report and null for an unknown one", async () => {
    const store = new InMemoryTestReports();

    await store.upsertLatest(report({ commit: "abc123" }));

    expect(await store.forCommit("o/r", "abc123")).toMatchObject({
      commit: "abc123",
    });
    expect(await store.forCommit("o/r", "zzz")).toBeNull();
  });
});

describe("InMemoryTestReports forCommitWithHistory", () => {
  const file = (name: string) => ({
    id: `${name}.test.ts::runs`,
    name: "runs",
    file: `${name}.test.ts`,
  });

  it("completes the commit's report with files only an earlier commit on the branch ran", async () => {
    const store = new InMemoryTestReports({ now: ticking() });

    await store.upsertLatest(
      report({
        commit: "one",
        branch: "main",
        tests: [file("b")],
        outcomes: { [file("b").id]: true },
      }),
    );
    await store.upsertLatest(
      report({
        commit: "two",
        branch: "main",
        tests: [file("a")],
        outcomes: { [file("a").id]: true },
      }),
    );
    await store.upsertLatest(
      report({
        commit: "other",
        branch: "lore/ticket-7",
        tests: [file("c")],
        outcomes: { [file("c").id]: false },
      }),
    );

    expect(await store.forCommitWithHistory("o/r", "two")).toMatchObject({
      commit: "two",
      tests: [file("a"), file("b")],
      outcomes: { [file("a").id]: true, [file("b").id]: true },
    });
  });

  it("returns null when CI never reported the commit, however much earlier history there is", async () => {
    const store = new InMemoryTestReports({ now: ticking() });

    await store.upsertLatest(report({ commit: "one", branch: "main" }));

    expect(await store.forCommitWithHistory("o/r", "unseen")).toBeNull();
  });
});

describe("InMemoryTestReports newestEvidence", () => {
  it("carries only src/a.test.ts's failed result from the old report that also ran src/b.test.ts, so b keeps no result from it", async () => {
    const store = new InMemoryTestReports({ now: ticking() });

    await store.upsertLatest(
      report({
        commit: "old",
        branch: "main",
        tests: [
          { id: "a::old", name: "runs", file: "src/a.test.ts" },
          { id: "b::old", name: "runs", file: "src/b.test.ts" },
        ],
        outcomes: { "a::old": false, "b::old": true },
      }),
    );

    for (let n = 0; n < 60; n++) {
      await store.upsertLatest(
        report({
          commit: `c${n}`,
          branch: "main",
          tests: [{ id: `c::${n}`, name: "runs", file: "src/c.test.ts" }],
          outcomes: { [`c::${n}`]: true },
        }),
      );
    }

    expect(
      (await store.newestEvidence("O/R", "main", ["src/a.test.ts"]))?.outcomes,
    ).toEqual({ "c::59": true, "a::old": false });
  });

  it("names the commit of the newest report that ran each file, the full ids 0…054 for src/c.test.ts and a…a for src/a.test.ts without execution evidence, and none for src/b.test.ts, whose newest report was stored under deadbeef, a short hex a branch can be named", async () => {
    const store = new InMemoryTestReports({ now: ticking() });
    const ran = (id: string, file: string) => ({ id, name: "runs", file });

    await store.upsertLatest(
      report({
        commit: "a".repeat(40),
        branch: "main",
        tests: [ran("a::old", "src/a.test.ts"), ran("b::old", "src/b.test.ts")],
        outcomes: { "a::old": true, "b::old": true },
      }),
    );
    await store.upsertLatest(
      report({
        commit: "deadbeef",
        branch: "main",
        tests: [ran("b::main", "src/b.test.ts")],
        outcomes: { "b::main": true },
      }),
    );

    for (let n = 0; n < 55; n++) {
      await store.upsertLatest(
        report({
          commit: String(n).padStart(40, "0"),
          branch: "main",
          tests: [ran(`c::${n}`, "src/c.test.ts")],
          outcomes: { [`c::${n}`]: true },
        }),
      );
    }

    expect(
      (
        await store.newestEvidence("o/r", "main", [
          "src/a.test.ts",
          "src/b.test.ts",
        ])
      )?.anchoredAt,
    ).toEqual({
      "src/c.test.ts": "54".padStart(40, "0"),
      "src/a.test.ts": "a".repeat(40),
    });
  });
});

describe("InMemoryTestReports newestEvidence of a report in parts", () => {
  it("names b…b for src/b.test.ts, the commit its part ran at, and the stored e…e for src/a.test.ts, which the report names no run commit for", async () => {
    const store = new InMemoryTestReports({ now: ticking() });
    const ran = (id: string, file: string) => ({ id, name: "runs", file });

    await store.upsertLatest(
      report({
        commit: "e".repeat(40),
        branch: "main",
        tests: [ran("a::t", "src/a.test.ts"), ran("b::t", "src/b.test.ts")],
        outcomes: { "a::t": true, "b::t": true },
        ranAt: { "src/b.test.ts": "b".repeat(40) },
      }),
    );

    expect((await store.newestEvidence("o/r", "main", []))?.anchoredAt).toEqual(
      { "src/a.test.ts": "e".repeat(40), "src/b.test.ts": "b".repeat(40) },
    );
  });
});

describe("PgTestReports", () => {
  it("upserts on the (repo, commit) key and returns the stored row with a string id", async () => {
    const calls: Array<{ text: string; params?: unknown[] }> = [];
    const pool: PgPool = {
      async query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }> {
        calls.push({ text, params });

        return {
          rows: [
            {
              id: 7,
              repo: "o/r",
              commit: "abc123",
              branch: "lore/ticket-7",
              tests: [],
              outcomes: {},
              received_at: new Date(0),
            },
          ] as T[],
        };
      },
    };

    const row = await new PgTestReports(pool).upsertLatest(report());

    expect(calls[0].text).toContain("ON CONFLICT (repo, commit) DO UPDATE");
    expect(calls[0].params?.slice(0, 3)).toEqual([
      "o/r",
      "abc123",
      "lore/ticket-7",
    ]);
    expect(row).toEqual({
      id: "7",
      repo: "o/r",
      commit: "abc123",
      branch: "lore/ticket-7",
      tests: [],
      outcomes: {},
      receivedAt: new Date(0),
    });
  });

  it("queries pipeline.test_reports by repo and branch and returns the latest row", async () => {
    const calls: Array<{ text: string; params?: unknown[] }> = [];
    const pool: PgPool = {
      async query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }> {
        calls.push({ text, params });

        return {
          rows: [
            {
              id: 7,
              repo: "o/r",
              commit: "abc123",
              branch: "lore/ticket-7",
              tests: [],
              outcomes: {},
              received_at: new Date(0),
            },
          ] as T[],
        };
      },
    };

    const result = await new PgTestReports(pool).latestForBranch(
      "o/r",
      "lore/ticket-7",
    );

    expect(calls[0].text).toContain("WHERE repo = $1 AND branch = $2");
    expect(calls[0].params).toEqual(["o/r", "lore/ticket-7"]);
    expect(result?.branch).toBe("lore/ticket-7");
  });

  it("reads the commit's row, then at most 50 earlier rows of its branch, newest first", async () => {
    const calls: Array<{ text: string; params?: unknown[] }> = [];
    const stored = {
      id: 7,
      repo: "o/r",
      commit: "abc123",
      branch: "main",
      tests: [],
      outcomes: {},
      received_at: new Date(5),
    };
    const pool: PgPool = {
      async query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }> {
        calls.push({ text, params });

        return { rows: [stored] as T[] };
      },
    };

    await new PgTestReports(pool).forCommitWithHistory("o/r", "abc123");

    expect(calls.map((call) => call.params)).toEqual([
      ["o/r", "abc123"],
      ["o/r", "main", "abc123", new Date(5), 50],
    ]);
    expect(calls[1].text).toContain("ORDER BY received_at DESC, id DESC");
  });
});
