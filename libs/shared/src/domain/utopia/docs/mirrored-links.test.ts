import { describe, it, expect } from "vitest";
import {
  adrLinksOf,
  anchoredTestsOf,
  codeLinksOf,
  hashedCodeLinkPaths,
  testLinksOf,
} from "./mirrored-links.js";

const PATH = "specs/count/spec.md";

describe("testLinksOf", () => {
  it("returns one link for src/a.test.ts cited twice and adds src/c.test.ts, which only the report anchors", () => {
    const text =
      "FR1 — Counts. ([validated by one](../../src/a.test.ts#L4), [validated by two](../../src/a.test.ts#L9))";

    expect(
      testLinksOf(PATH, text, {
        files: ["src/c.test.ts", "src/a.test.ts"],
        violated: false,
      }).map((link) => link.path),
    ).toEqual(["src/a.test.ts", "src/c.test.ts"]);
  });
});

describe("codeLinksOf", () => {
  it("returns one link per cited line, keyed by its hash, so two citations of count.ts@1a2b3c4d are one", () => {
    const text =
      "FR1 — Counts. ([`count.ts@1a2b3c4d`](../../src/count.ts#L12), [`count.ts@1a2b3c4d`](../../src/count.ts#L14), [`count.ts@5e6f7a8b`](../../src/count.ts#L30))";

    expect(codeLinksOf(PATH, text).map((link) => link.line)).toEqual([14, 30]);
  });

  it("reads count.ts@1a2b3c4d written at line 12 at line 40, where the definition carrying its hash now starts, and keeps line 30 for a hash no definition carries", () => {
    const text =
      "FR1 — Counts. ([`count.ts@1a2b3c4d`](../../src/count.ts#L12), [`count.ts@5e6f7a8b`](../../src/count.ts#L30))";
    const definitions = new Map([
      [
        "src/count.ts",
        [
          { anchorHash: "1a2b3c4d", start: 40 },
          { anchorHash: "1a2b3c4d", start: 90 },
          { anchorHash: null, start: 12 },
        ],
      ],
    ]);

    expect(
      codeLinksOf(PATH, text, definitions).map((link) => link.line),
    ).toEqual([40, 30]);
  });
});

describe("adrLinksOf", () => {
  it("links ADR-052 and ADR-7 to the documents numbered 52 and 7 and drops ADR-99", () => {
    expect(
      adrLinksOf("Per ADR-052, ADR-7 and ADR-99.", [
        "adrs/ADR-007-floor.md",
        "adrs/ADR-052-utopia.md",
      ]).map((link) => link.path),
    ).toEqual(["adrs/ADR-052-utopia.md", "adrs/ADR-007-floor.md"]);
  });
});

describe("anchoredTestsOf", () => {
  it("returns statement 2 violated by the failing t2 and statement 3 passed by t1, ignoring another spec's anchor", () => {
    const run = {
      tests: [
        {
          id: "t1",
          name: "a",
          file: "src/a.test.ts",
          spec: [`${PATH}#3`, `${PATH}#2`],
        },
        { id: "t2", name: "b", file: "src/b.test.ts", spec: `${PATH}#2` },
        {
          id: "t3",
          name: "c",
          file: "src/c.test.ts",
          spec: "specs/other/spec.md#2",
        },
      ],
      outcomes: { t1: true, t2: false, t3: false },
      anchoredAt: {
        "src/a.test.ts": "c1",
        "src/b.test.ts": "c1",
        "src/c.test.ts": "c1",
      },
    };
    const atC1 = [
      "## Requirements",
      "",
      "- FR1 — Adds.",
      "- FR2 — Stops.",
      "- FR3 — Resets.",
      "- FR4 — Counts.",
      "",
    ].join("\n");

    expect(
      Object.fromEntries(
        anchoredTestsOf({
          repo: "o/r",
          path: PATH,
          run,
          specsAt: new Map([["c1", atC1]]),
        }),
      ),
    ).toEqual({
      [`o/r:${PATH}#s:fr3`]: {
        files: ["src/a.test.ts", "src/b.test.ts"],
        violated: true,
      },
      [`o/r:${PATH}#s:fr4`]: { files: ["src/a.test.ts"], violated: false },
    });
  });
});

describe("hashedCodeLinkPaths", () => {
  it("names src/count.ts once for its two hashed links and leaves out src/plain.ts, cited with no hash", () => {
    const file = [
      "## Requirements",
      "",
      "- FR1 — Counts. ([`count.ts@1a2b3c4d`](../../src/count.ts#L12), [`plain.ts`](../../src/plain.ts#L3))",
      "- FR2 — Stops. ([`count.ts@5e6f7a8b`](../../src/count.ts#L30))",
      "",
    ].join("\n");

    expect(hashedCodeLinkPaths(PATH, file)).toEqual(["src/count.ts"]);
  });
});
