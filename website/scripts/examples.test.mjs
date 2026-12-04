import { test } from "node:test";
import assert from "node:assert/strict";
import { examplesIn, moduleOf, placed, problemsIn } from "./examples.mjs";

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

test("reads a ts block whose fence carries line marks after the language, and not a tsx block", () => {
  assert.deepEqual(
    examplesIn(
      "```ts {2-3}\nconst a = 1;\n```\n\n```tsx\nconst b = <a />;\n```",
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

test("reports a compiler finding in page-0/example-1.ts line 25 as memory.md:25 with its message", () => {
  const pageOf = new Map([
    ["page-0/example-1.ts", "website/docs/sdk/memory.md"],
  ]);
  const output = [
    "page-0/example-1.ts(25,6): error TS2339: Property 'writes' does not exist on type 'Memory'.",
    "  a line that continues the finding",
    "page-9/other.ts(3,1): error TS2304: Cannot find name 'x'.",
  ].join("\n");

  assert.deepEqual(problemsIn(output, pageOf), [
    "website/docs/sdk/memory.md:25: Property 'writes' does not exist on type 'Memory'.",
  ]);
});

test("reads src/config.ts as the file of a ts block whose fence carries that name as its title", () => {
  const page = '```ts title="src/config.ts"\nexport const limit = 5;\n```';

  assert.deepEqual(examplesIn(page), [
    { line: 2, code: "export const limit = 5;", file: "src/config.ts" },
  ]);
});

test("places a page's named example at its name under the page's folder, and one with no name as example-1.ts", () => {
  const { files, problems } = placed("example.md", "page-3", [
    { line: 2, code: "export const limit = 5;", file: "src/config.ts" },
    { line: 9, code: "const a = 1;" },
  ]);

  assert.deepEqual(problems, []);
  assert.deepEqual(
    files.map((file) => file.path),
    ["page-3/src/config.ts", "page-3/example-1.ts"],
  );
  assert.equal(files[0].text, "\nexport const limit = 5;\nexport {};\n");
});

test("refuses, by the line of its fence, an example named ../config.ts, /etc/config.ts or config.js, and writes none of them", () => {
  const { files, problems } = placed("example.md", "page-0", [
    { line: 2, code: "", file: "../config.ts" },
    { line: 6, code: "", file: "/etc/config.ts" },
    { line: 10, code: "", file: "config.js" },
  ]);

  assert.deepEqual(files, []);
  assert.deepEqual(problems, [
    "example.md:1: an example's title must be a .ts file inside the example's folder: ../config.ts",
    "example.md:5: an example's title must be a .ts file inside the example's folder: /etc/config.ts",
    "example.md:9: an example's title must be a .ts file inside the example's folder: config.js",
  ]);
});

test("refuses the second example of a page named src/config.ts and keeps the first", () => {
  const { files, problems } = placed("example.md", "page-0", [
    { line: 2, code: "export const a = 1;", file: "src/config.ts" },
    { line: 8, code: "export const b = 2;", file: "src/config.ts" },
  ]);

  assert.deepEqual(
    files.map((file) => file.text),
    ["\nexport const a = 1;\nexport {};\n"],
  );
  assert.deepEqual(problems, [
    "example.md:7: two examples of this page are named src/config.ts",
  ]);
});

test("refuses src/./config.ts and src//config.ts as second examples named src/config.ts, and keeps the first", () => {
  const { files, problems } = placed("example.md", "page-0", [
    { line: 2, code: "export const a = 1;", file: "src/config.ts" },
    { line: 8, code: "export const b = 2;", file: "src/./config.ts" },
    { line: 14, code: "export const c = 3;", file: "src//config.ts" },
  ]);

  assert.deepEqual(
    files.map((file) => [file.path, file.text]),
    [["page-0/src/config.ts", "\nexport const a = 1;\nexport {};\n"]],
  );
  assert.deepEqual(problems, [
    "example.md:7: two examples of this page are named src/config.ts",
    "example.md:13: two examples of this page are named src/config.ts",
  ]);
});

test("refuses a.ts/b.ts after a.ts, and src.ts after src.ts/index.ts: a name cannot be both a file and a folder", () => {
  const fileFirst = placed("example.md", "page-0", [
    { line: 2, code: "", file: "a.ts" },
    { line: 6, code: "", file: "a.ts/b.ts" },
  ]);
  const folderFirst = placed("example.md", "page-0", [
    { line: 2, code: "", file: "src.ts/index.ts" },
    { line: 6, code: "", file: "src.ts" },
  ]);

  assert.deepEqual(
    [fileFirst.files.length, fileFirst.problems],
    [
      1,
      [
        "example.md:5: an example cannot be both a file and a folder: a.ts/b.ts and a.ts",
      ],
    ],
  );
  assert.deepEqual(
    [folderFirst.files.length, folderFirst.problems],
    [
      1,
      [
        "example.md:5: an example cannot be both a file and a folder: src.ts and src.ts/index.ts",
      ],
    ],
  );
});

test("refuses an example with no name whose numbered name, example-1.ts, an earlier example of the page took as its title", () => {
  const { files, problems } = placed("example.md", "page-0", [
    { line: 2, code: "export const a = 1;", file: "example-1.ts" },
    { line: 8, code: "const b = 2;" },
  ]);

  assert.deepEqual(
    files.map((file) => file.path),
    ["page-0/example-1.ts"],
  );
  assert.deepEqual(problems, [
    "example.md:7: two examples of this page are named example-1.ts",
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
