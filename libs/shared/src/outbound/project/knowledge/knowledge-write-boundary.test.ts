import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const srcDir = resolve(import.meta.dirname, "../../..");

const PORT_FILES = [
  "outbound/project/knowledge/knowledge-write.ts",
  "outbound/project/knowledge/knowledge-layer-memory.ts",
  "domain/knowledge-items.ts",
];

const RELATIVE_IMPORT = /(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;

function reached(start: string): string[] {
  const seen = new Set<string>();
  const pending = [resolve(srcDir, start)];

  for (let file = pending.pop(); file; file = pending.pop()) {
    if (!seen.has(file)) {
      seen.add(file);
      pending.push(...importsOf(file));
    }
  }

  return [...seen].map((file) => relative(srcDir, file));
}

function importsOf(file: string): string[] {
  return [...readFileSync(file, "utf8").matchAll(RELATIVE_IMPORT)]
    .map(([, specifier]) =>
      resolve(dirname(file), specifier!.replace(/\.js$/, ".ts")),
    )
    .filter((target) => existsSync(target));
}

describe("the knowledge layer's write interface and item shapes", () => {
  it("reach nothing under domain/utopia or outbound/utopia, through any import", () => {
    const files = PORT_FILES.flatMap(reached);

    expect(files).toContain(join("domain", "github-entries.ts"));
    expect(
      files.filter((file) => /^(domain|outbound)\/utopia\//.test(file)),
    ).toEqual([]);
  });
});
