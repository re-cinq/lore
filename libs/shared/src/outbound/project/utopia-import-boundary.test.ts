import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const projectDir = import.meta.dirname;

function sourceFiles(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return sourceFiles(join(dir, entry.name), `${prefix}${entry.name}/`);
    }

    return entry.name.endsWith(".ts") ? [`${prefix}${entry.name}`] : [];
  });
}

const SHARED_ADAPTER_TESTS = [
  "trace/trace-contract.test.ts",
  "knowledge/context-assembly-facts.acceptance.test.ts",
];

function isUtopiaAdapterFileOrTest(path: string): boolean {
  const source = path.replace(/\.test\.ts$/, ".ts");

  return (
    /^(trace|knowledge)\/(test-helpers\/)?[^/]*utopia[^/]*$/.test(source) ||
    source === "trace/mirrored-docs-pg.ts" ||
    SHARED_ADAPTER_TESTS.includes(path)
  );
}

describe("outbound/project and domain/utopia", () => {
  it("lets only the Utopia adapter files under trace and knowledge and their tests import domain/utopia", () => {
    const importers = sourceFiles(projectDir).filter((path) =>
      /from "[^"]*domain\/utopia\//.test(
        readFileSync(join(projectDir, path), "utf8"),
      ),
    );

    expect(importers).not.toEqual([]);
    expect(
      importers.filter((path) => !isUtopiaAdapterFileOrTest(path)),
    ).toEqual([]);
  });
});
