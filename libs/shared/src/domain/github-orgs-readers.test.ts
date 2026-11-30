import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const THE_ONE_READER = "libs/shared/src/domain/github-orgs.ts";
const ENV_READ = /\.GITHUB_ORGS\b|\[["'`]GITHUB_ORGS["'`]\]/;
const SOURCE_FILE = /(?<!\.test)\.tsx?$/;

describe("the readers of GITHUB_ORGS", () => {
  it("names libs/shared/src/domain/github-orgs.ts as the only source file under apps/*/src and libs/*/src that reads GITHUB_ORGS from an environment", () => {
    const files = existingSourceFiles();
    const readers = files
      .filter((file) => ENV_READ.test(readFileSync(file, "utf8")))
      .map((file) => relative(REPO_ROOT, file));

    expect(files.length).toBeGreaterThan(1000);
    expect(readers).toEqual([THE_ONE_READER]);
  });
});

function existingSourceFiles(): string[] {
  return sourceRoots().flatMap((root) => {
    try {
      return sourceFilesUnder(root);
    } catch {
      return [];
    }
  });
}

function sourceRoots(): string[] {
  return ["apps", "libs"].flatMap((group) =>
    readdirSync(join(REPO_ROOT, group), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(REPO_ROOT, group, entry.name, "src")),
  );
}

function sourceFilesUnder(root: string): string[] {
  return readdirSync(root, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && SOURCE_FILE.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !file.includes("/node_modules/"));
}
