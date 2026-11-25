import { describe, it, expect } from "vitest";
import { UtopiaTrace } from "./trace-utopia.js";
import type { MirroredDocRecords } from "./mirrored-docs-pg.js";

const SHIPPED = { status: "shipped" as const, label: "Shipped" };

const records: MirroredDocRecords = {
  listed: async (kind) =>
    kind === "spec"
      ? [
          { repo: "o/r", path: "specs/a/spec.md", status: SHIPPED },
          { repo: "o/s", path: "specs/b/plan.md", status: SHIPPED },
        ]
      : [],
  docsSource: async () => null,
  latestRun: async () => undefined,
};

const noReads = (asked: string[]) => ({
  documentByExternalId: async (_kb: string, _source: string, id: string) => {
    asked.push(id);

    return null;
  },
});

describe("UtopiaTrace", () => {
  it("lists every repo's specs with the status Lore recorded, none for a spec file other than spec.md", async () => {
    const trace = new UtopiaTrace(records, noReads([]));

    expect(await trace.allSpecs()).toEqual([
      { repo: "o/r", filePath: "specs/a/spec.md", status: SHIPPED },
      { repo: "o/s", filePath: "specs/b/plan.md", status: null },
    ]);
  });

  it("reads a null source and an empty document for a repo with no docs source, asking Utopia nothing", async () => {
    const asked: string[] = [];
    const trace = new UtopiaTrace(records, noReads(asked));

    expect({
      source: await trace.source("o/r", "specs/a/spec.md"),
      statements: (await trace.document("o/r", "specs/a/spec.md")).statements,
      asked,
    }).toEqual({ source: null, statements: [], asked: [] });
  });
});
