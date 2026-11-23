import { describe, it, expect } from "vitest";
import { codeFilesToMirror } from "./coverage-files.js";

const TREE = [
  "src/a.ts",
  "apps/web/page.tsx",
  "scripts/run.js",
  "lib/x.jsx",
  "src/a.test.ts",
  "src/b.spec.js",
  "src/types.d.ts",
  "vendor/lib.min.js",
  "dist/index.js",
  "apps/web/node_modules/pkg/index.js",
  "README.md",
];

describe("codeFilesToMirror", () => {
  it("selects src/a.ts, page.tsx, run.js and x.jsx and leaves out tests, type declarations, minified, dist and node_modules files", () => {
    expect(codeFilesToMirror(TREE, null)).toEqual([
      "src/a.ts",
      "apps/web/page.tsx",
      "scripts/run.js",
      "lib/x.jsx",
    ]);
  });

  it("selects only what the code globs of .lore/ingest.yml match when it declares them", () => {
    expect(codeFilesToMirror(TREE, "code:\n  - apps/**/*.tsx\n")).toEqual([
      "apps/web/page.tsx",
    ]);
  });
});
