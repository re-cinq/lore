import { describe, it, expect } from "vitest";
import { coverageText } from "./context-assembly-utopia-coverage-text.js";

interface RowParts {
  object?: string;
  value?: string;
  qualifiers?: Record<string, string | number>;
}
const row = (subject: string, phrase: string, parts: RowParts = {}) => [
  null,
  subject,
  phrase,
  parts.object ?? null,
  parts.value ?? null,
  parts.qualifiers ?? {},
  null,
  null,
];

const codeTuple = JSON.stringify({
  e: [
    ["re-cinq/lore:f1", "SourceFile", true],
    ["re-cinq/lore:f1#prFooter", "CodeDefinition", true],
  ],
  s: [
    row("re-cinq/lore:f1", "path", {
      value: "libs/shared/src/domain/pr-body.ts",
    }),
    row("re-cinq/lore:f1", "defines", { object: "re-cinq/lore:f1#prFooter" }),
    row("re-cinq/lore:f1#prFooter", "symbol", { value: "prFooter" }),
    row("re-cinq/lore:f1#prFooter", "kind", { value: "function" }),
    row("re-cinq/lore:f1#prFooter", "exported", { value: "false" }),
    row("re-cinq/lore:f1#prFooter", "line_start", { value: "20" }),
    row("re-cinq/lore:f1#prFooter", "line_end", { value: "31" }),
  ],
  external_id: "code:libs/shared/src/domain/pr-body.ts",
});

const RUNNER = "re-cinq/lore:src/runner.ts";

const classTuple = JSON.stringify({
  e: [
    [RUNNER, "SourceFile", true],
    [`${RUNNER}#Runner`, "CodeDefinition", true],
    [`${RUNNER}#Runner.step`, "CodeDefinition", true],
    ["re-cinq/lore:src/base.ts#Base", "CodeDefinition", true],
    [`${RUNNER}#advance`, "CodeDefinition", true],
  ],
  s: [
    row(RUNNER, "path", { value: "src/runner.ts" }),
    row(RUNNER, "defines", { object: `${RUNNER}#Runner` }),
    row(`${RUNNER}#Runner`, "symbol", { value: "Runner" }),
    row(`${RUNNER}#Runner`, "kind", { value: "class" }),
    row(`${RUNNER}#Runner`, "exported", { value: "true" }),
    row(`${RUNNER}#Runner`, "line_start", { value: "1" }),
    row(`${RUNNER}#Runner`, "line_end", { value: "7" }),
    row(`${RUNNER}#Runner`, "extends", {
      object: "re-cinq/lore:src/base.ts#Base",
    }),
    row(RUNNER, "defines", { object: `${RUNNER}#Runner.step` }),
    row(`${RUNNER}#Runner.step`, "symbol", { value: "Runner.step" }),
    row(`${RUNNER}#Runner.step`, "kind", { value: "method" }),
    row(`${RUNNER}#Runner.step`, "exported", { value: "true" }),
    row(`${RUNNER}#Runner.step`, "line_start", { value: "3" }),
    row(`${RUNNER}#Runner.step`, "line_end", { value: "3" }),
    row(`${RUNNER}#Runner`, "contains", { object: `${RUNNER}#Runner.step` }),
    row(`${RUNNER}#Runner.step`, "references", {
      object: `${RUNNER}#advance`,
    }),
    row(RUNNER, "defines", { object: `${RUNNER}#advance` }),
    row(`${RUNNER}#advance`, "symbol", { value: "advance" }),
    row(`${RUNNER}#advance`, "kind", { value: "function" }),
    row(`${RUNNER}#advance`, "exported", { value: "false" }),
    row(`${RUNNER}#advance`, "line_start", { value: "9" }),
    row(`${RUNNER}#advance`, "line_end", { value: "11" }),
  ],
});

describe("coverageText", () => {
  it("renders a code: item as its file with prFooter defined at L20-L31", () => {
    expect(
      coverageText("code:libs/shared/src/domain/pr-body.ts", codeTuple),
    ).toEqual(
      [
        "libs/shared/src/domain/pr-body.ts",
        "  function prFooter (L20-L31)",
      ].join("\n"),
    );
  });

  it("keeps the id and the raw text of a chunk that is no tuple", () => {
    expect(coverageText("code:a.ts", " tail of a split item ")).toEqual(
      "code:a.ts\ntail of a split item",
    );
  });
  it("nests Runner.step under class Runner with kind and exported", () => {
    expect(coverageText("code:src/runner.ts", classTuple)).toEqual(
      [
        "src/runner.ts",
        "  class Runner (L1-L7, exported) extends Base",
        "    method Runner.step (L3-L3, exported) references advance",
        "  function advance (L9-L11)",
      ].join("\n"),
    );
  });
});
