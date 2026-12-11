import { describe, it, expect, vi } from "vitest";
import {
  selectTrace,
  traceBackendFor,
  traceBackendOf,
  utopiaTraceFrom,
} from "./trace-select.js";
import {
  installBackend,
  projectBackend,
  resolveBackend,
  type KnowledgeLayerName,
} from "../../../domain/knowledge-backend.js";
import type { PgPool } from "../../memory-store.js";
import type { TracePort } from "./trace-port.js";
import { recordTraceRead } from "../../otel/trace-metrics.js";

vi.mock("../../otel/trace-metrics.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../otel/trace-metrics.js")>()),
  recordTraceRead: vi.fn(),
}));

const NO_POOL: PgPool = {
  query: async () => {
    throw new Error("the pool was read");
  },
};

const loreAnswering = (calls: string[]): TracePort =>
  ({
    listSpecs: async () => {
      calls.push("lore listSpecs");

      return ["specs/a/spec.md"];
    },
    testsCovering: async () => {
      calls.push("lore testsCovering");

      return [];
    },
  }) as unknown as TracePort;

const utopiaAnswering = (calls: string[]): TracePort =>
  ({
    listSpecs: async () => {
      calls.push("utopia listSpecs");

      return ["specs/b/spec.md"];
    },
    testsCovering: async () => {
      calls.push("utopia testsCovering");

      return [];
    },
  }) as unknown as TracePort;

describe("traceBackendOf", () => {
  it("reads lore when LORE_TRACE_BACKEND is unset, and utopia and both as named", () => {
    expect([
      traceBackendOf({}),
      traceBackendOf({ LORE_TRACE_BACKEND: "utopia" }),
      traceBackendOf({ LORE_TRACE_BACKEND: "both" }),
    ]).toEqual(["lore", "utopia", "both"]);
  });

  it("throws naming LORE_TRACE_BACKEND for a backend it does not know", () => {
    expect(() => traceBackendOf({ LORE_TRACE_BACKEND: "dgraph" })).toThrow(
      "LORE_TRACE_BACKEND must be lore, utopia or both, not dgraph",
    );
  });
});

describe("traceBackendFor", () => {
  it("follows LORE_TRACE_BACKEND alone where neither the project nor the install names a layer, so the internal cluster's both keeps comparing", () => {
    expect([
      traceBackendFor({}),
      traceBackendFor({ LORE_TRACE_BACKEND: "both" }),
      traceBackendFor({ LORE_TRACE_BACKEND: "utopia" }),
      traceBackendFor({ UTOPIA_API_URL: "u", UTOPIA_TOKEN: "t" }),
    ]).toEqual(["lore", "both", "utopia", "lore"]);
  });

  it("answers utopia for a project whose layer is utopia, over LORE_TRACE_BACKEND both or lore", () => {
    expect([
      traceBackendFor({ LORE_TRACE_BACKEND: "both" }, "utopia"),
      traceBackendFor({ LORE_TRACE_BACKEND: "lore" }, "utopia"),
    ]).toEqual(["utopia", "utopia"]);
  });

  it("keeps the comparison LORE_TRACE_BACKEND both asks for under a project whose layer is lore, and answers lore otherwise", () => {
    expect([
      traceBackendFor({ LORE_TRACE_BACKEND: "both" }, "lore"),
      traceBackendFor({ LORE_TRACE_BACKEND: "utopia" }, "lore"),
      traceBackendFor({}, "lore"),
    ]).toEqual(["both", "lore", "lore"]);
  });

  it("reads the install's LORE_KNOWLEDGE_LAYER where the project names none, and the project's layer over it", () => {
    expect([
      traceBackendFor({ LORE_KNOWLEDGE_LAYER: "utopia" }),
      traceBackendFor({ LORE_KNOWLEDGE_LAYER: "utopia" }, "lore"),
      traceBackendFor({
        LORE_KNOWLEDGE_LAYER: "lore",
        LORE_TRACE_BACKEND: "both",
      }),
    ]).toEqual(["utopia", "lore", "both"]);
  });

  it("reads trace and context of a project that names its layer, or of an install that names one, from the same store", () => {
    const cases: Array<[NodeJS.ProcessEnv, KnowledgeLayerName | undefined]> = [
      [
        { LORE_TRACE_BACKEND: "both", UTOPIA_API_URL: "u", UTOPIA_TOKEN: "t" },
        "lore",
      ],
      [{ LORE_TRACE_BACKEND: "lore" }, "utopia"],
      [{ LORE_KNOWLEDGE_LAYER: "utopia" }, undefined],
      [
        {
          LORE_KNOWLEDGE_LAYER: "lore",
          UTOPIA_API_URL: "u",
          UTOPIA_TOKEN: "t",
        },
        undefined,
      ],
    ];
    const answering = (backend: string) =>
      backend === "both" ? "lore" : backend;

    expect(
      cases.map(([env, layer]) => [
        answering(traceBackendFor(env, layer)),
        resolveBackend(
          undefined,
          projectBackend({ knowledgeLayer: layer }),
          env,
        ),
      ]),
    ).toEqual([
      ["lore", "lore"],
      ["utopia", "utopia"],
      ["utopia", "utopia"],
      ["lore", "lore"],
    ]);
    expect(installBackend({ LORE_KNOWLEDGE_LAYER: "utopia" })).toBe("utopia");
  });
});

describe("selectTrace", () => {
  it("returns Dgraph's port itself under lore and never builds Utopia's reads", () => {
    const lore = loreAnswering([]);
    const built: string[] = [];

    expect(
      selectTrace("lore", lore, () => {
        built.push("utopia");

        return utopiaAnswering([]);
      }),
    ).toBe(lore);
    expect(built).toEqual([]);
  });

  it("lists the specs and reads testsCovering from Utopia under utopia, asking Dgraph nothing", async () => {
    const calls: string[] = [];
    const trace = selectTrace("utopia", loreAnswering(calls), () =>
      utopiaAnswering(calls),
    );

    expect(await trace.listSpecs("o/r")).toEqual(["specs/b/spec.md"]);
    await trace.testsCovering("o/r", { file: "src/a.ts" });
    expect(calls).toEqual(["utopia listSpecs", "utopia testsCovering"]);
  });

  it("lists Dgraph's specs under both and reports the spec each store lists alone", async () => {
    const differences: string[] = [];
    const trace = selectTrace(
      "both",
      loreAnswering([]),
      () => utopiaAnswering([]),
      ({ difference }) => differences.push(difference),
    );

    expect(await trace.listSpecs("o/r")).toEqual(["specs/a/spec.md"]);
    await vi.waitFor(() =>
      expect(differences).toEqual([
        '$.specs/a/spec.md: lore "specs/a/spec.md", utopia undefined',
        '$.specs/b/spec.md: lore undefined, utopia "specs/b/spec.md"',
      ]),
    );
  });
});

describe("utopiaTraceFrom", () => {
  it("refuses a document read naming stations when UTOPIA_API_URL or UTOPIA_TOKEN is unset, reading no table", async () => {
    const reads = utopiaTraceFrom(
      { UTOPIA_API_URL: "http://utopia" },
      NO_POOL,
      "stations",
    );

    await expect(reads.document("o/r", "specs/a/spec.md")).rejects.toThrow(
      "stations has no Utopia reader (UTOPIA_API_URL or UTOPIA_TOKEN unset)",
    );
  });
  it("counts the refused read as a failed document read of the Utopia adapter", async () => {
    vi.mocked(recordTraceRead).mockClear();
    const reads = utopiaTraceFrom({}, NO_POOL, "stations");

    await reads.document("o/r", "specs/a/spec.md").catch(() => undefined);

    expect(vi.mocked(recordTraceRead).mock.calls).toEqual([
      ["document", "error"],
    ]);
  });
});
