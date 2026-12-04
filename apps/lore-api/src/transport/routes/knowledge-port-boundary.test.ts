import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const routesDir = import.meta.dirname;

const READING_ROUTES = ["memory", "context", "tickets"];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("routes that read the knowledge layer", () => {
  it("import neither Utopia's read client nor a Utopia shape under memory, context and tickets", () => {
    const files = READING_ROUTES.flatMap((name) =>
      sourceFiles(join(routesDir, name)),
    );
    const importers = files.filter((file) =>
      /(from|import)\s*\(?\s*["'][^"']*(utopia-reads|read-shapes|domain\/utopia\/|lore-shared\/utopia\/)[^"']*["']/.test(
        readFileSync(file, "utf8"),
      ),
    );

    expect(files).not.toEqual([]);
    expect(importers.map((file) => file.slice(routesDir.length + 1))).toEqual(
      [],
    );
  });
});
