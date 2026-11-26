import { describe, it, expect } from "vitest";
import { docDocument } from "./doc-text.js";
import { statementItems } from "./doc-statements.js";
import {
  fileOfDocText,
  mirroredTraceDocument,
  type MirroredDocument,
} from "./mirrored-trace-document.js";

const PATH = "specs/count/spec.md";
const DOC = "re-cinq/lore:specs/count/spec.md";

const SPEC = [
  "# Feature Specification: Counting",
  "",
  "| Field | Value |",
  "| ----- | ----- |",
  "| Status | Shipped |",
  "",
  "## Background",
  "",
  "Counting started as a script in 2024.",
  "",
  "## Requirements",
  "",
  "- FR1 — The counter adds one per round, as ADR-52 decided and ADR-99 never did. ([validated by counts rounds](../../src/a.test.ts#L4), [validated by stops twice](../../src/a.test.ts#L12), [`count.ts@1a2b3c4d`](../../src/count.ts#L12))",
  "- FR2 — The counter stops at ten.",
  "",
  "## Acceptance Criteria",
  "",
  "- The counter reads ten after ten rounds. ([validated by reads ten](../../src/b.test.ts#L3))",
  "",
].join("\n");

const TEXT = String(
  docDocument({ repo: "re-cinq/lore", path: PATH, content: SPEC, kind: "spec" })
    .content,
);

const derive = (overrides: Partial<MirroredDocument> = {}) =>
  mirroredTraceDocument({
    repo: "re-cinq/lore",
    path: PATH,
    text: TEXT,
    adrPaths: ["adrs/ADR-052-utopia.md"],
    ...overrides,
  });

const statementAt = (ordinal: number, overrides?: Partial<MirroredDocument>) =>
  derive(overrides).statements.find((s) => s.ordinal === ordinal);

describe("fileOfDocText", () => {
  it("returns the file without the File, Repository, Kind and Status lines the docs source leads it with", () => {
    expect(fileOfDocText(TEXT)).toBe(SPEC);
  });
});

describe("mirroredTraceDocument", () => {
  it("reads the title, the Background and Requirements sections, the description and the coverage of specs/count/spec.md from its doc text", () => {
    const document = derive();

    expect({
      title: document.title,
      sections: document.sections,
      description: document.description,
      coverage: document.coverage,
    }).toEqual({
      title: "Feature Specification: Counting",
      sections: [
        { uid: `${DOC}#section-0`, heading: "Background", ordinal: 0 },
        { uid: `${DOC}#section-1`, heading: "Requirements", ordinal: 1 },
      ],
      description: "Counting started as a script in 2024.",
      coverage: { testable: 3, covered: 2, untestable: 1, ratio: 2 / 3 },
    });
  });

  it("gives FR1 its kind, testability, section, one test link per test file, its code line and ADR-52 but not ADR-99, which the base does not hold", () => {
    expect(statementAt(1)).toEqual({
      uid: `${DOC}#s:fr1`,
      ordinal: 1,
      text: SPEC.split("\n")[12].slice(2),
      kind: "list-item",
      testability: "testable",
      sectionUid: `${DOC}#section-1`,
      state: "tested",
      links: [
        {
          kind: "test",
          label: "a.test.ts",
          path: "src/a.test.ts",
          line: 12,
          detail: "validated by stops twice",
        },
        { kind: "code", label: "count.ts", path: "src/count.ts", line: 12 },
        { kind: "adr", label: "ADR-52", path: "adrs/ADR-052-utopia.md" },
      ],
    });
  });

  it("marks FR2 tested and violated when the report's failing src/c.test.ts test anchors specs/count/spec.md#2", () => {
    const run = {
      tests: [
        {
          id: "t9",
          name: "stops at ten",
          file: "src/c.test.ts",
          spec: `${PATH}#2`,
        },
      ],
      outcomes: { t9: false },
      anchoredAt: { "src/c.test.ts": "c1" },
    };

    expect(
      statementAt(2, { run, specsAt: new Map([["c1", SPEC]]) }),
    ).toMatchObject({
      state: "tested",
      violated: true,
      links: [{ kind: "test", label: "c.test.ts", path: "src/c.test.ts" }],
    });
  });

  it("links the anchor specs/count/spec.md#2, counted before FR0 was inserted above FR1, to FR2 at ordinal 3 and not to FR1, which took its place", () => {
    const inserted = SPEC.replace(
      "- FR1 — The counter",
      "- FR0 — The counter starts at zero.\n- FR1 — The counter",
    );
    const run = {
      tests: [
        {
          id: "t9",
          name: "stops at ten",
          file: "src/c.test.ts",
          spec: `${PATH}#2`,
        },
      ],
      outcomes: { t9: false },
      anchoredAt: { "src/c.test.ts": "c1" },
    };
    const atHead = {
      run,
      specsAt: new Map([["c1", SPEC]]),
      text: String(
        docDocument({
          repo: "re-cinq/lore",
          path: PATH,
          content: inserted,
          kind: "spec",
        }).content,
      ),
    };

    expect(
      [2, 3].map((ordinal) => {
        const statement = statementAt(ordinal, atHead);

        return [statement?.text.slice(0, 3), statement?.violated];
      }),
    ).toEqual([
      ["FR1", undefined],
      ["FR2", true],
    ]);
  });

  it("links nothing for the anchor specs/count/spec.md#2 when its file names no anchoring commit, or the spec at that commit was not read", () => {
    const run = (anchoredAt: Record<string, string>) => ({
      tests: [
        {
          id: "t9",
          name: "stops at ten",
          file: "src/c.test.ts",
          spec: `${PATH}#2`,
        },
      ],
      outcomes: { t9: false },
      anchoredAt,
    });

    expect(
      [
        statementAt(2, { run: run({}), specsAt: new Map([["c1", SPEC]]) }),
        statementAt(2, { run: run({ "src/c.test.ts": "c1" }) }),
      ].map((statement) => [statement?.state, statement?.violated]),
    ).toEqual([
      ["untested", undefined],
      ["untested", undefined],
    ]);
  });

  it("names FR1, FR2 and the background sentence as their stmt: items name their Statement entities", () => {
    const pushed = statementItems({
      repo: "re-cinq/lore",
      path: PATH,
      content: SPEC,
      commit: "abc123",
      kind: "spec",
    }).flatMap((statementItem) =>
      statementItem.e
        .filter(([, kind]) => kind === "Statement")
        .map(([name]) => name),
    );

    expect(
      derive()
        .statements.slice(0, 3)
        .map((s) => s.uid),
    ).toEqual(pushed.slice(0, 3));
  });

  it("reads the acceptance criterion as kind acceptance-criterion with its test link and no section or testability", () => {
    expect(statementAt(3)).toEqual({
      uid: `${DOC}#s:4f599f64-ac`,
      ordinal: 3,
      text: "The counter reads ten after ten rounds. ([validated by reads ten](../../src/b.test.ts#L3))",
      kind: "acceptance-criterion",
      state: "tested",
      links: [
        {
          kind: "test",
          label: "b.test.ts",
          path: "src/b.test.ts",
          line: 3,
          detail: "validated by reads ten",
        },
      ],
    });
  });
});
