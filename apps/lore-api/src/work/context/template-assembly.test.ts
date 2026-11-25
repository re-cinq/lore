import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock(
  "@re-cinq/lore-server-core/features/context/context-assembly.js",
  () => ({
    assembleContext: vi.fn(async () => ({ text: "" })),
  }),
);
vi.mock("../utopia/memory/utopia-memory-search.js", () => ({
  utopiaAssemblyOptions: async () => ({}),
}));

import type { Pool } from "pg";
import { assembleContext } from "@re-cinq/lore-server-core/features/context/context-assembly.js";
import { templateAssembly } from "./template-assembly.js";

const ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ENV };
  vi.clearAllMocks();
});

const poolLogging = (sqls: string[]) =>
  ({
    query: async (sql: string) => {
      sqls.push(sql);

      return { rows: [] };
    },
  }) as unknown as Pool;

const assembleFor = (pool: Pool) =>
  templateAssembly(pool, "squash merge", {
    repo: "o/r",
    crossRepoRequested: false,
    settings: { crossRepo: false },
    backend: "utopia",
  });

const couplingPort = () => vi.mocked(assembleContext).mock.calls[0][2]?.graph;

describe("templateAssembly", () => {
  it("hands the assembly a coupling port that reads the Utopia mirror's specs when LORE_TRACE_BACKEND is utopia and no Dgraph is set", async () => {
    const sqls: string[] = [];

    delete process.env.LORE_DGRAPH_HTTP;
    process.env.LORE_TRACE_BACKEND = "utopia";
    process.env.UTOPIA_API_URL = "http://127.0.0.1:9/";
    process.env.UTOPIA_TOKEN = "utp_pat_1";
    await assembleFor(poolLogging(sqls));
    await couplingPort()?.graphContext("o/r");
    expect(sqls.some((sql) => /lore\.utopia_pushed_items/.test(sql))).toBe(
      true,
    );
  });

  it("hands the assembly no coupling port under lore with no Dgraph, so the section answers disabled", async () => {
    delete process.env.LORE_DGRAPH_HTTP;
    delete process.env.LORE_TRACE_BACKEND;
    await assembleFor(poolLogging([]));
    expect(couplingPort()).toBeNull();
  });
});
