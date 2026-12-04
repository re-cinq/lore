import { test } from "node:test";
import assert from "node:assert/strict";
import { examplesIn, moduleOf, problemsIn } from "./examples.mjs";

const PAGE = [
  "# Memory",
  "",
  "```ts",
  'import { LoreClient } from "@re-cinq/lore-sdk";',
  "const lore = LoreClient.fromEnv();",
  "```",
  "",
  "```bash",
  "npm install @re-cinq/lore-sdk",
  "```",
  "",
  "~~~typescript",
  "const limit = 5;",
  "~~~",
].join("\n");

test("reads the ts block on line 4 and the typescript block on line 13 of a page, and not its bash block", () => {
  assert.deepEqual(examplesIn(PAGE), [
    {
      line: 4,
      code: 'import { LoreClient } from "@re-cinq/lore-sdk";\nconst lore = LoreClient.fromEnv();',
    },
    { line: 13, code: "const limit = 5;" },
  ]);
});

test("reads no example from a page with a js block and a text block", () => {
  assert.deepEqual(
    examplesIn("```js\nconst a = 1;\n```\n\n```text\nts\n```"),
    [],
  );
});

test("reads a ts block whose fence carries a title after the language, and not a tsx block", () => {
  assert.deepEqual(
    examplesIn(
      '```ts title="memory.ts"\nconst a = 1;\n```\n\n```tsx\nconst b = <a />;\n```',
    ),
    [{ line: 2, code: "const a = 1;" }],
  );
});

test("reads a ts block left open to the end of the page", () => {
  assert.deepEqual(examplesIn("intro\n\n```ts\nconst a = 1;"), [
    { line: 4, code: "const a = 1;" },
  ]);
});

test("reads an empty ts block as an example with no code", () => {
  assert.deepEqual(examplesIn("```ts\n```"), [{ line: 2, code: "" }]);
});

test("writes the example of line 4 as a module with its code on line 4", () => {
  assert.equal(
    moduleOf({ line: 4, code: "const limit = 5;" }),
    "\n\n\nconst limit = 5;\nexport {};\n",
  );
});

test("reports a compiler finding in example-0-1.ts line 25 as memory.md:25 with its message", () => {
  const pageOf = new Map([["example-0-1", "website/docs/sdk/memory.md"]]);
  const output = [
    "/work/.examples-x/example-0-1.ts(25,6): error TS2339: Property 'writes' does not exist on type 'Memory'.",
    "  a line that continues the finding",
    "/work/.examples-x/other.ts(3,1): error TS2304: Cannot find name 'x'.",
  ].join("\n");

  assert.deepEqual(problemsIn(output, pageOf), [
    "website/docs/sdk/memory.md:25: Property 'writes' does not exist on type 'Memory'.",
  ]);
});

test("reports the compiler's own words when it failed with no finding on a page", () => {
  const output = "error TS5083: Cannot read file '/work/tsconfig.json'.\n";

  assert.deepEqual(problemsIn(output, new Map()), [
    "error TS5083: Cannot read file '/work/tsconfig.json'.",
  ]);
});

test("reports nothing for a compiler that printed nothing", () => {
  assert.deepEqual(problemsIn("", new Map()), []);
});
