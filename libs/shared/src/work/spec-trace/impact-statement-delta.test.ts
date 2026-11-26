import { describe, it, expect } from "vitest";
import {
  baseStatements,
  diffStatements,
  specFileImpact,
  type BaseStatement,
} from "./impact-statement-delta.js";
import { createHash } from "node:crypto";
import { fakeTracePort } from "../../outbound/project/trace/test-helpers/fake-trace-port.js";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

function graphRef(text: string, tests: string[] = []): BaseStatement {
  return {
    xid: `acme/repo|specs/x/spec.md|${text.slice(0, 8)}`,
    textHash: hash(text),
    text,
    specTitle: "X Spec",
    tests: tests.map((file) => ({ file, name: "t", line: 1 })),
  };
}

const SPEC = `# X Spec

## Functional Requirements

The widget MUST render on mount.

The widget MUST unmount cleanly.
`;

describe("diffStatements", () => {
  it("reports nothing changed when the file still contains every known statement", () => {
    const graph = [
      graphRef("The widget MUST render on mount."),
      graphRef("The widget MUST unmount cleanly."),
    ];

    expect(diffStatements(SPEC, graph)).toEqual({
      changed: [],
      addedTexts: [],
    });
  });

  it("reports a statement whose text the file no longer contains", () => {
    const graph = [
      graphRef("The widget MUST render on mount."),
      graphRef("The widget MUST render within 100ms.", ["test/widget.test.ts"]),
    ];

    expect(diffStatements(SPEC, graph)).toMatchObject({
      changed: [
        {
          text: "The widget MUST render within 100ms.",
          tests: [{ file: "test/widget.test.ts" }],
        },
      ],
    });
  });

  it("counts a statement present in the file but absent from the graph as added", () => {
    const graph = [graphRef("The widget MUST render on mount.")];

    expect(diffStatements(SPEC, graph)).toMatchObject({
      addedTexts: ["The widget MUST unmount cleanly."],
      changed: [],
    });
  });

  it("ignores acceptance-criteria segments, which are not Statement nodes", () => {
    const withAc = `${SPEC}
## Acceptance Criteria

The widget renders in under a second.
`;

    const graph = [
      graphRef("The widget MUST render on mount."),
      graphRef("The widget MUST unmount cleanly."),
    ];

    expect(diffStatements(withAc, graph)).toEqual({
      changed: [],
      addedTexts: [],
    });
  });

  it("treats an empty graph as every statement added rather than as drift", () => {
    expect(diffStatements(SPEC, [])).toMatchObject({
      addedTexts: [
        "The widget MUST render on mount.",
        "The widget MUST unmount cleanly.",
      ],
      changed: [],
    });
  });
});

describe("baseStatements", () => {
  it("reads the title, the section and the linked tests of each statement from the markdown", () => {
    const markdown = `# X Spec\n\n## Rendering\n\nThe widget MUST render on mount. ([validated by renders](../../test/widget.test.ts#L12))\n`;

    expect(baseStatements("specs/x/spec.md", markdown)).toMatchObject([
      {
        specTitle: "X Spec",
        section: "Rendering",
        tests: [{ file: "test/widget.test.ts", line: 12 }],
      },
    ]);
  });

  it("leaves out the acceptance criteria of the spec on the default branch, which are not statements", () => {
    const markdown = `# X Spec\n\n## Rendering\n\nThe widget MUST render on mount.\n\n## Acceptance Criteria\n\nThe widget renders in under a second.\n`;

    expect(
      baseStatements("specs/x/spec.md", markdown).map((stmt) => stmt.text),
    ).toEqual(["The widget MUST render on mount."]);
  });

  it("gives two identical statements under different headings the store's two ids, in the order of their ordinals", () => {
    const markdown = `# X Spec\n\n## Mount\n\nThe widget MUST log.\n\n## Unmount\n\nThe widget MUST log.\n`;
    const stored = (key: string) => ({
      key,
      specPath: "specs/x/spec.md",
      specTitle: "X Spec",
      text: "The widget MUST log.",
      codeFiles: new Set<string>(),
      testFiles: new Set<string>(),
      tests: [],
    });

    expect(
      baseStatements("specs/x/spec.md", markdown, [
        stored("o/r|specs/x/spec.md|3"),
        stored("o/r|specs/x/spec.md|1"),
      ]).map((stmt) => stmt.xid),
    ).toEqual(["o/r|specs/x/spec.md|1", "o/r|specs/x/spec.md|3"]);
  });

  it("orders two identical Utopia statements by the ordinals 4 and 9 they carry, not by the digits their names end with", () => {
    const markdown = `# X Spec\n\n## Mount\n\nThe widget MUST log.\n\n## Unmount\n\nThe widget MUST log.\n`;
    const stored = (key: string, ordinal: number) => ({
      key,
      ordinal,
      specPath: "specs/x/spec.md",
      specTitle: "X Spec",
      text: "The widget MUST log.",
      codeFiles: new Set<string>(),
      testFiles: new Set<string>(),
      tests: [],
    });

    expect(
      baseStatements("specs/x/spec.md", markdown, [
        stored("o/r:specs/x/spec.md#s:0a1b2c39-2", 9),
        stored("o/r:specs/x/spec.md#s:0a1b2c39", 4),
      ]).map((stmt) => stmt.xid),
    ).toEqual([
      "o/r:specs/x/spec.md#s:0a1b2c39",
      "o/r:specs/x/spec.md#s:0a1b2c39-2",
    ]);
  });

  it("gives the store's statement and its test file to the second of two identical statements when only the second, at ordinal 1, is linked", () => {
    const markdown = `# X Spec\n\n## Mount\n\nThe widget MUST log.\n\n## Unmount\n\nThe widget MUST log.\n`;
    const linked = {
      key: "o/r:specs/x/spec.md#s:0a1b2c39-2",
      ordinal: 1,
      specPath: "specs/x/spec.md",
      specTitle: "X Spec",
      text: "The widget MUST log.",
      codeFiles: new Set<string>(),
      testFiles: new Set(["test/log.test.ts"]),
      tests: [],
    };

    expect(
      baseStatements("specs/x/spec.md", markdown, [linked]).map((stmt) => [
        stmt.xid,
        stmt.tests.map((test) => test.file),
      ]),
    ).toEqual([
      ["specs/x/spec.md::The widget MUST log.", []],
      [linked.key, ["test/log.test.ts"]],
    ]);
  });
});

describe("specFileImpact", () => {
  const repo = "acme/widget";
  const specPath = "specs/widget/spec.md";
  const tested = (text: string) =>
    `# X Spec\n\n## Functional Requirements\n\n${text} ([validated by renders](test/widget.test.ts#L12))\n`;

  it("reports the edited statement with the test that still claims to validate it", async () => {
    const port = fakeTracePort({
      sources: { [specPath]: tested("The widget MUST render within 100ms.") },
    });

    expect(
      await specFileImpact(port, repo, { path: specPath, content: SPEC }, []),
    ).toMatchObject({
      statements: [
        {
          specPath,
          specTitle: "X Spec",
          statementText: expect.stringContaining(
            "The widget MUST render within 100ms.",
          ),
          evidence: "statement-edit",
          changeKind: "changed",
          tests: [{ file: "test/widget.test.ts", line: 12 }],
        },
      ],
    });
  });

  it("reports no changed statement when the spec still contains the projected text", async () => {
    const port = fakeTracePort({
      sources: {
        [specPath]:
          "# X Spec\n\n## Functional Requirements\n\nThe widget MUST render on mount.\n",
      },
    });

    expect(
      await specFileImpact(port, repo, { path: specPath, content: SPEC }, []),
    ).toMatchObject({
      statements: [],
      added: 1,
    });
  });

  it("lists an edited statement whose only test the store links from the test side, naming that test file", async () => {
    const port = fakeTracePort({
      sources: {
        [specPath]:
          "# X Spec\n\n## Functional Requirements\n\nThe widget MUST render within 100ms.\n",
      },
    });
    const coupled = {
      key: "acme/widget|specs/widget/spec.md|0",
      specPath,
      specTitle: "X Spec",
      text: "The widget MUST render within 100ms.",
      codeFiles: new Set<string>(),
      testFiles: new Set(["test/widget.test.ts"]),
      tests: [],
    };

    expect(
      await specFileImpact(port, repo, { path: specPath, content: SPEC }, [
        coupled,
      ]),
    ).toMatchObject({
      changedWithoutTests: 0,
      statements: [
        {
          xid: coupled.key,
          tests: [{ file: "test/widget.test.ts", name: "", line: 0 }],
        },
      ],
    });
  });

  it("counts every statement as added for a spec the store never held", async () => {
    expect(
      await specFileImpact(
        fakeTracePort({}),
        repo,
        { path: specPath, content: SPEC },
        [],
      ),
    ).toEqual({ statements: [], added: 2, changedWithoutTests: 0 });
  });
});
