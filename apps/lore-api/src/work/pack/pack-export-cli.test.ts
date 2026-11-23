import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { packExportMain } from "./pack-export-cli.js";

function directoryWith(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "pack-export-cli-"));

  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }

  return root;
}

describe("packExportMain", () => {
  it("removes stale old-line/pipeline.yaml and keeps .github/workflows/pack-lint.yml and LICENSE", async () => {
    const target = directoryWith({
      "old-line/pipeline.yaml": "line: {}",
      "old-line/agents/gone.md": "gone",
      ".github/workflows/pack-lint.yml": "name: pack-lint",
      LICENSE: "Apache",
      ".gitignore": "node_modules",
      "README.md": "hand written",
    });

    const exitCode = await packExportMain([target], () => {});

    expect({
      exitCode,
      staleLine: existsSync(join(target, "old-line")),
      workflow: readFileSync(
        join(target, ".github/workflows/pack-lint.yml"),
        "utf8",
      ),
      license: readFileSync(join(target, "LICENSE"), "utf8"),
      gitignore: existsSync(join(target, ".gitignore")),
      readmeRewritten: readFileSync(join(target, "README.md"), "utf8"),
    }).toMatchObject({
      exitCode: 0,
      staleLine: false,
      workflow: "name: pack-lint",
      license: "Apache",
      gitignore: true,
      readmeRewritten: expect.stringContaining("Lore"),
    });
  });

  it("prints the usage and exits 2 with no target directory", async () => {
    const printed: string[] = [];

    const exitCode = await packExportMain([], (line) => printed.push(line));

    expect({ exitCode, printed }).toEqual({
      exitCode: 2,
      printed: ["usage: pack-export <target directory>"],
    });
  });
});
