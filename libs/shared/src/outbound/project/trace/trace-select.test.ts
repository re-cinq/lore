import { describe, it, expect, vi } from "vitest";
import {
  selectTrace,
  traceBackendOf,
  utopiaTraceFrom,
} from "./trace-select.js";
import type { PgPool } from "../../memory-store.js";
import type { TracePort } from "./trace-port.js";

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
});
