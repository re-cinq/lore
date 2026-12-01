import { describe, it, expect, vi } from "vitest";
import type { Pool } from "pg";
import { assembleContext } from "@re-cinq/lore-server-core/features/context/context-assembly.js";
import type { AssemblyTrace } from "@re-cinq/lore-shared/project/knowledge/context-assembly.js";
import { noUtopiaReader } from "@re-cinq/lore-shared/knowledge-backend.js";
import { assembleForEval, sourcesOf } from "./assembled-for-eval.js";

vi.mock(
  "@re-cinq/lore-server-core/features/context/context-assembly.js",
  () => ({ assembleContext: vi.fn() }),
);
vi.mock("@re-cinq/lore-server-core/features/context/cross-repo.js", () => ({
  repoContextSettings: () =>
    Promise.resolve({
      crossRepo: false,
      contextBackend: "lore",
      utopiaMirror: false,
    }),
}));
vi.mock("../utopia/memory/utopia-memory-search.js", () => ({
  utopiaAssemblyOptions: () => Promise.resolve({}),
}));

type Section = AssemblyTrace["sections"][number];

function section(over: Partial<Section>): Section {
  return {
    header: "Architecture Decisions",
    source: "adrs",
    priority: 2,
    status: "ok",
    allocatedBudget: 2000,
    rawTokens: 500,
    finalTokens: 500,
    truncated: false,
    included: true,
    items: [],
    ...over,
  };
}

const trace = (sections: Section[]) => ({ sections }) as AssemblyTrace;

describe("sourcesOf", () => {
  it("lists the path and tokens of every item in an included section", () => {
    expect(
      sourcesOf(
        trace([
          section({
            items: [
              { text: "a", tokens: 400, source_path: "adrs/ADR-032.md" },
              { text: "b", tokens: 100, source_path: "adrs/ADR-044.md" },
            ],
          }),
        ]),
      ),
    ).toEqual([
      { path: "adrs/ADR-032.md", section: "adrs", tokens: 400 },
      { path: "adrs/ADR-044.md", section: "adrs", tokens: 100 },
    ]);
  });

  it("leaves out the items of a section the budget dropped", () => {
    expect(
      sourcesOf(
        trace([
          section({
            included: false,
            items: [{ text: "a", tokens: 400, source_path: "a.ts" }],
          }),
        ]),
      ),
    ).toEqual([]);
  });

  it("counts an item with no path under an empty path, so its tokens still weigh on the total", () => {
    expect(
      sourcesOf(trace([section({ items: [{ text: "graph", tokens: 30 }] })])),
    ).toEqual([{ path: "", section: "adrs", tokens: 30 }]);
  });

  it("leaves out the line saying a section has no Utopia reader, so it is not graded as a source", () => {
    expect(
      sourcesOf(
        trace([
          section({
            source: "code",
            items: [{ text: noUtopiaReader("code"), tokens: 7 }],
          }),
        ]),
      ),
    ).toEqual([]);
  });

  it("returns no sources when the assembly carried no trace", () => {
    expect(sourcesOf(undefined)).toEqual([]);
  });
});

describe("assembleForEval", () => {
  it("forwards templateName 'review' to the assembly", async () => {
    vi.mocked(assembleContext).mockResolvedValue({
      text: "",
      trace: undefined,
    } as Awaited<ReturnType<typeof assembleContext>>);

    await assembleForEval({} as Pool, "o/r", "q", {
      backend: "lore",
      templateName: "review",
    });

    expect(assembleContext).toHaveBeenCalledWith(
      expect.anything(),
      "q",
      expect.objectContaining({ templateName: "review", backend: "lore" }),
    );
  });
});
