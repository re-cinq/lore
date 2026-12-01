import { describe, expect, it } from "vitest";
import type {
  TraceDocument,
  TraceStatement,
} from "../../domain/spec-trace/assemble-trace-document.js";
import { findDrift } from "./findings.js";
import type { DriftAssertion } from "./spec-drift-rules.js";

function makeDoc(
  filePath: string,
  statements: TraceStatement[],
): TraceDocument {
  return {
    filePath,
    title: filePath,
    description: "",
    sections: [{ uid: "s1", heading: "Behavior", ordinal: 1 }],
    statements,
    coverage: { testable: 0, covered: 0, untestable: 0, ratio: 0 },
  };
}

function makeStatement(overrides: Partial<TraceStatement>): TraceStatement {
  return {
    uid: "0x1",
    ordinal: 1,
    text: "The cart totals its lines.",
    state: "tested",
    links: [],
    ...overrides,
  };
}

function assertion(name: string, kind: string): DriftAssertion {
  return { name, kind, description: "" };
}

function heuristicSources(
  docs: TraceDocument[],
  assertionsBySpec: Record<string, DriftAssertion[]>,
  known: Set<string>,
) {
  return {
    specPaths: () => Promise.resolve(docs.map((spec) => spec.filePath)),
    document: (path: string) =>
      Promise.resolve(
        docs.find((spec) => spec.filePath === path) ?? makeDoc(path, []),
      ),
    assertionsFor: (path: string) =>
      Promise.resolve(assertionsBySpec[path] ?? []),
    knownSymbols: () => Promise.resolve(known),
  };
}

describe("findDrift heuristic fallback", () => {
  it("falls back to decideHeuristicDrift for an unprojected spec and surfaces missing top-level symbols", async () => {
    const docs = [makeDoc("specs/widget/spec.md", [])];
    const assertionsBySpec = {
      "specs/widget/spec.md": [
        assertion("AlphaWidget", "class"),
        assertion("BetaProps", "interface"),
        assertion("GammaId", "type"),
        assertion("PresentFn", "function"),
        assertion("GET /widgets", "endpoint"),
        assertion("widgetStatus", "field"),
      ],
    };
    const found = await findDrift(
      heuristicSources(docs, assertionsBySpec, new Set(["presentfn"])),
      3,
    );
    const surfacedText = (found[0]?.statements ?? [])
      .map((statement) => statement.text)
      .join(" | ");

    expect(found.map((spec) => spec.specPath)).toEqual([
      "specs/widget/spec.md",
    ]);
    expect(surfacedText).toMatch(/AlphaWidget[\s\S]*BetaProps[\s\S]*GammaId/);
    expect(surfacedText).not.toMatch(/PresentFn|GET \/widgets|widgetStatus/);
  });

  it("requires both divergence above DIVERGENCE_THRESHOLD and at least MIN_MISSING_ASSERTIONS scorable symbols", async () => {
    const present = Array.from({ length: 13 }, (_, index) =>
      assertion(`present${index}`, "function"),
    );
    const docs = [
      makeDoc("specs/below-floor/spec.md", []),
      makeDoc("specs/below-ratio/spec.md", []),
      makeDoc("specs/past-threshold/spec.md", []),
    ];
    const assertionsBySpec = {
      "specs/below-floor/spec.md": [
        assertion("missOne", "function"),
        assertion("missTwo", "function"),
        assertion("present0", "function"),
        assertion("present1", "function"),
        assertion("GET /one", "endpoint"),
        assertion("GET /two", "endpoint"),
        assertion("statusField", "field"),
      ],
      "specs/below-ratio/spec.md": [
        assertion("missRatioA", "function"),
        assertion("missRatioB", "function"),
        assertion("missRatioC", "function"),
        ...present,
      ],
      "specs/past-threshold/spec.md": [
        assertion("driftFnA", "function"),
        assertion("driftFnB", "function"),
        assertion("driftFnC", "function"),
        assertion("present0", "function"),
      ],
    };
    const known = new Set(
      present.map((symbolAssertion) => symbolAssertion.name.toLowerCase()),
    );
    const found = await findDrift(
      heuristicSources(docs, assertionsBySpec, known),
      5,
    );

    expect(found.map((spec) => spec.specPath)).toEqual([
      "specs/past-threshold/spec.md",
    ]);
  });

  it("does not flag a spec whose divergence equals DIVERGENCE_THRESHOLD exactly", async () => {
    const present = Array.from({ length: 12 }, (_, index) =>
      assertion(`present${index}`, "function"),
    );
    const docs = [makeDoc("specs/at-threshold/spec.md", [])];
    const assertionsBySpec = {
      "specs/at-threshold/spec.md": [
        assertion("missA", "function"),
        assertion("missB", "function"),
        assertion("missC", "function"),
        ...present,
      ],
    };
    const known = new Set(
      present.map((symbolAssertion) => symbolAssertion.name.toLowerCase()),
    );

    expect(
      await findDrift(heuristicSources(docs, assertionsBySpec, known), 5),
    ).toEqual([]);
  });

  it("keeps projected specs on decideGraphDrift exclusively without applying the heuristic", async () => {
    const missingAssertions = [
      assertion("extraMissing1", "function"),
      assertion("extraMissing2", "function"),
      assertion("extraMissing3", "function"),
      assertion("extraMissing4", "function"),
    ];
    const docs = [
      makeDoc("specs/clean-projected/spec.md", [
        makeStatement({ ordinal: 1, violated: false }),
      ]),
      makeDoc("specs/violated-projected/spec.md", [
        makeStatement({
          ordinal: 2,
          text: "Cart totals lines.",
          violated: true,
          sectionUid: "s1",
        }),
      ]),
      makeDoc("specs/unprojected/spec.md", []),
    ];
    const assertionsBySpec = {
      "specs/clean-projected/spec.md": missingAssertions,
      "specs/violated-projected/spec.md": missingAssertions,
      "specs/unprojected/spec.md": missingAssertions,
    };
    const found = await findDrift(
      heuristicSources(docs, assertionsBySpec, new Set()),
      5,
    );

    expect(found.map((spec) => spec.specPath)).toEqual([
      "specs/violated-projected/spec.md",
      "specs/unprojected/spec.md",
    ]);
    expect(found[0]?.statements.map((statement) => statement.text)).toEqual([
      "Cart totals lines.",
    ]);
    expect(
      (found[1]?.statements ?? [])
        .map((statement) => statement.text)
        .join(" | "),
    ).toContain("extraMissing1");
  });
});

describe("findDrift heuristic statement wording", () => {
  it("words each surfaced statement as the kind and name, followed by the description when there is one", async () => {
    const docs = [makeDoc("specs/widget/spec.md", [])];
    const assertionsBySpec = {
      "specs/widget/spec.md": [
        { name: "AlphaWidget", kind: "class", description: "renders the cart" },
        { name: "BetaWidget", kind: "class", description: "" },
        { name: "GammaWidget", kind: "type", description: "" },
      ],
    };
    const found = await findDrift(
      heuristicSources(docs, assertionsBySpec, new Set()),
      3,
    );

    expect(found).toEqual([
      {
        specPath: "specs/widget/spec.md",
        statements: [
          {
            text: "class AlphaWidget: renders the cart",
            ordinal: 1,
            reason: "missing-symbol",
            links: [],
          },
          {
            text: "class BetaWidget",
            ordinal: 2,
            reason: "missing-symbol",
            links: [],
          },
          {
            text: "type GammaWidget",
            ordinal: 3,
            reason: "missing-symbol",
            links: [],
          },
        ],
      },
    ]);
  });
});

describe("findDrift heuristic fallback refusals", () => {
  const unprojected = [makeDoc("specs/widget/spec.md", [])];
  const threeMissing = {
    "specs/widget/spec.md": [
      assertion("AlphaWidget", "class"),
      assertion("BetaWidget", "class"),
      assertion("GammaWidget", "class"),
    ],
  };

  it("fails rather than reporting no drift when the assertions source errors", async () => {
    const sources = {
      ...heuristicSources(unprojected, threeMissing, new Set()),
      assertionsFor: () => Promise.reject(new Error("graph down")),
    };

    await expect(findDrift(sources, 3)).rejects.toThrow("graph down");
  });

  it("fails rather than reporting no drift when the known-symbols source errors", async () => {
    const sources = {
      ...heuristicSources(unprojected, threeMissing, new Set()),
      knownSymbols: () => Promise.reject(new Error("index down")),
    };

    await expect(findDrift(sources, 3)).rejects.toThrow("index down");
  });

  it("fails when the known-symbols source answers something that is not a set", async () => {
    const sources = {
      ...heuristicSources(unprojected, threeMissing, new Set()),
      knownSymbols: () => Promise.resolve(null as unknown as Set<string>),
    };

    await expect(findDrift(sources, 3)).rejects.toThrow(
      new TypeError("Cannot read properties of null (reading 'has')"),
    );
  });

  it("reports no heuristic drift when only one of the two heuristic inputs is given", async () => {
    const { assertionsFor, knownSymbols, ...graphOnly } = heuristicSources(
      unprojected,
      threeMissing,
      new Set(),
    );

    await expect(
      findDrift({ ...graphOnly, assertionsFor }, 3),
    ).resolves.toEqual([]);
    await expect(findDrift({ ...graphOnly, knownSymbols }, 3)).resolves.toEqual(
      [],
    );
  });
});
