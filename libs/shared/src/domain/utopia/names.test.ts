import { describe, it, expect } from "vitest";
import {
  blobUrl,
  githubPage,
  isStatementOf,
  markdownFilename,
  personName,
  slug,
  statementItemIdOf,
  statementKeyOf,
  statementNames,
  statementPathOf,
} from "./names.js";

describe("slug", () => {
  it("lower-cases Fix: the Build (#12)! as fix-the-build-12 and cuts a 80-letter title to 60 characters", () => {
    expect([
      slug("Fix: the Build (#12)!"),
      slug("a".repeat(80)).length,
    ]).toEqual(["fix-the-build-12", 60]);
  });

  it("ends a title cut inside a word break without a dash", () => {
    expect(slug(`${"a".repeat(59)} b`)).toEqual("a".repeat(59));
  });
});

describe("markdownFilename", () => {
  it("joins pr-7 and Add a thing as pr-7-add-a-thing.md and keeps the id alone when the title has no letters", () => {
    expect([
      markdownFilename("pr-7", "Add a thing"),
      markdownFilename("pr-7", "!!!"),
    ]).toEqual(["pr-7-add-a-thing.md", "pr-7.md"]);
  });
});

describe("names on host ghe.example.com", () => {
  it("names the default branch tree https://ghe.example.com/o/r/blob/HEAD", () => {
    expect(blobUrl("o/r", "ghe.example.com")).toBe(
      "https://ghe.example.com/o/r/blob/HEAD",
    );
  });

  it("names a page https://ghe.example.com/o/r/pull/7", () => {
    expect(githubPage("o/r/pull/7", "ghe.example.com")).toBe(
      "https://ghe.example.com/o/r/pull/7",
    );
  });

  it("names the person ghe.example.com/octocat", () => {
    expect(personName("octocat", "ghe.example.com")).toBe(
      "ghe.example.com/octocat",
    );
  });
});

const words = (...texts: string[]) =>
  texts.map((text, ordinal) => ({ ordinal, text }));

describe("statementNames", () => {
  it("keeps the name #s:fr2 of FR2 and the hash name of the unlabelled sentence after it when a statement is inserted above both", () => {
    const before = statementNames(
      "o/r",
      "specs/a.md",
      words("FR2 — Counts.", "Rounds end at ten."),
    );
    const after = statementNames(
      "o/r",
      "specs/a.md",
      words("FR1 — Starts.", "FR2 — Counts.", "Rounds end at ten."),
    );

    expect([after.get(1), after.get(2)]).toEqual([
      before.get(0),
      before.get(1),
    ]);
    expect(before.get(0)).toBe("o/r:specs/a.md#s:fr2");
  });

  it("names Counts every round. apart from Counts rounds. but counts  ROUNDS. with another test link as Counts rounds.", () => {
    const [counts, every, relinked] = [
      ...statementNames(
        "o/r",
        "specs/a.md",
        words(
          "Counts rounds. ([validated by counts](src/a.test.ts#L3))",
          "Counts every round.",
        ),
      ).values(),
      ...statementNames(
        "o/r",
        "specs/a.md",
        words("counts  ROUNDS. ([validated by counts](src/a.test.ts#L9))"),
      ).values(),
    ];

    expect(counts).not.toBe(every);
    expect(relinked).toBe(counts);
  });

  it("suffixes the second and third TBD. -2 and -3 in document order", () => {
    const names = [
      ...statementNames(
        "o/r",
        "specs/a.md",
        words("TBD.", "TBD.", "TBD."),
      ).values(),
    ];

    expect(names.map((name) => name.replace(/^.*#s:[0-9a-f]{8}/, ""))).toEqual([
      "",
      "-2",
      "-3",
    ]);
  });
});

describe("statementKeyOf", () => {
  it("reads fr13.2, fr1.1a, fr-001, fr4.5.1, fr9 and fr1 from the FR labels Lore's specs open statements with, and no label from FR14 carried two MUSTs", () => {
    expect(
      [
        "FR13.2 — Pushes.",
        "**FR1.1a** The block.",
        "**FR-001**: The pack.",
        "FR4.5.1: The URL.",
        "FR9.",
        "**FR1 — Lore keeps the commit.**",
        "FR14 carried two MUSTs.",
      ].map(statementKeyOf),
    ).toEqual([
      "fr13.2",
      "fr1.1a",
      "fr-001",
      "fr4.5.1",
      "fr9",
      "fr1",
      expect.stringMatching(/^[0-9a-f]{8}$/),
    ]);
  });
});

describe("statementPathOf", () => {
  it("reads the document's path from a #s:fr1 statement name and nothing from a #chain section name or an old #s0003 name", () => {
    expect(
      ["specs/a.md#s:fr1", "specs/a.md#chain", "specs/a.md#s0003"].map(
        statementPathOf,
      ),
    ).toEqual(["specs/a.md", null, null]);
  });
});

describe("statementItemIdOf", () => {
  it("names the item #s:fr13_2 of the document's path for the statement #s:fr13.2, also when Utopia answers it upper-cased as #S:FR13.2, and none for a #chain section name or an old #s0003 name", () => {
    expect(
      [
        "o/r:specs/a.md#s:fr13.2",
        "O/R:SPECS/A.MD#S:FR13.2",
        "o/r:specs/a.md#chain",
        "o/r:specs/a.md#s0003",
      ].map((name) => statementItemIdOf("specs/a.md", name)),
    ).toEqual([
      "stmt:specs/a.md#s:fr13_2",
      "stmt:specs/a.md#s:fr13_2",
      null,
      null,
    ]);
  });
});

describe("isStatementOf", () => {
  it("holds for the document's statement named in upper case and not for another file's statement or an old #s0001 name", () => {
    expect(
      [
        "O/R:specs/a.md#S:FR1",
        "o/r:specs/a.md.bak#s:fr1",
        "o/r:specs/a.md#s0001",
      ].map((name) => isStatementOf("o/r", "specs/a.md", name)),
    ).toEqual([true, false, false]);
  });
});
