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
import { assemblyScope, templateAssembly } from "./template-assembly.js";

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

  it("hands the assembly a coupling port that reads the Utopia mirror for o/r, whose knowledge layer is utopia, with LORE_TRACE_BACKEND unset and no Dgraph", async () => {
    const sqls: string[] = [];

    delete process.env.LORE_DGRAPH_HTTP;
    delete process.env.LORE_TRACE_BACKEND;
    process.env.UTOPIA_API_URL = "http://127.0.0.1:9/";
    process.env.UTOPIA_TOKEN = "utp_pat_1";
    await templateAssembly(poolLogging(sqls), "squash merge", {
      repo: "o/r",
      crossRepoRequested: false,
      settings: { crossRepo: false, knowledgeLayer: "utopia" },
      backend: "utopia",
    });
    await couplingPort()?.graphContext("o/r");
    expect(sqls.some((sql) => /lore\.utopia_pushed_items/.test(sql))).toBe(
      true,
    );
  });

  it("hands the assembly the settings' linked repos re-cinq/HALEngine when crossRepo is on", async () => {
    await templateAssembly(poolLogging([]), "engine jobs", {
      repo: "re-cinq/the-expert-ui",
      crossRepoRequested: false,
      settings: { crossRepo: true, linkedRepos: ["re-cinq/HALEngine"] },
      backend: "utopia",
    });

    expect(vi.mocked(assembleContext).mock.calls[0][2]).toMatchObject({
      crossRepo: true,
      linkedRepos: ["re-cinq/HALEngine"],
    });
  });

  it("hands the assembly the settings' linked base kb-docs / Team docs when crossRepo is on", async () => {
    await templateAssembly(poolLogging([]), "engine jobs", {
      repo: "re-cinq/the-expert-ui",
      crossRepoRequested: false,
      settings: {
        crossRepo: true,
        linkedBases: [{ kbId: "kb-docs", name: "Team docs" }],
      },
      backend: "utopia",
    });

    expect(vi.mocked(assembleContext).mock.calls[0][2]).toMatchObject({
      linkedBases: [{ kbId: "kb-docs", name: "Team docs" }],
    });
  });

  it("hands the assembly no coupling port under lore with no Dgraph, so the section answers disabled", async () => {
    delete process.env.LORE_DGRAPH_HTTP;
    delete process.env.LORE_TRACE_BACKEND;
    await assembleFor(poolLogging([]));
    expect(couplingPort()).toBeNull();
  });
});

describe("assemblyScope", () => {
  const poolWithSettings = (settings: object) =>
    ({ query: async () => ({ rows: [{ settings }] }) }) as unknown as Pool;
  const installWithUtopia = () => {
    process.env.UTOPIA_API_URL = "https://utopia.example";
    process.env.UTOPIA_TOKEN = "utp_pat_x";
  };
  const installWithoutUtopia = () => {
    delete process.env.UTOPIA_API_URL;
    delete process.env.UTOPIA_TOKEN;
  };

  it("reads Lore's own store for a request and a repository that name none, on an install without Utopia", async () => {
    installWithoutUtopia();

    expect(
      (await assemblyScope(poolWithSettings({}), "o/r", undefined)).backend,
    ).toBe("lore");
  });

  it("reads Utopia for a request and a repository that name none, on an install with Utopia", async () => {
    installWithUtopia();

    expect(
      (await assemblyScope(poolWithSettings({}), "o/r", undefined)).backend,
    ).toBe("utopia");
  });

  it("reads the repository's knowledge_layer before the install's LORE_KNOWLEDGE_LAYER, and that before the repository's context_backend", async () => {
    installWithUtopia();
    process.env.LORE_KNOWLEDGE_LAYER = "lore";
    const scopes = [
      await assemblyScope(
        poolWithSettings({
          knowledge_layer: "utopia",
          context_backend: "lore",
        }),
        "o/r",
        undefined,
      ),
      await assemblyScope(
        poolWithSettings({ context_backend: "utopia" }),
        "o/r",
        undefined,
      ),
    ];

    delete process.env.LORE_KNOWLEDGE_LAYER;

    expect(scopes.map((scope) => scope.backend)).toEqual(["utopia", "lore"]);
  });

  it("reads the store the repository's context_backend names, and the request's before it, whatever the install has", async () => {
    installWithoutUtopia();
    const pinned = poolWithSettings({ context_backend: "utopia" });

    expect([
      (await assemblyScope(pinned, "o/r", undefined)).backend,
      (await assemblyScope(pinned, "o/r", "both")).backend,
    ]).toEqual(["utopia", "both"]);
  });
});
