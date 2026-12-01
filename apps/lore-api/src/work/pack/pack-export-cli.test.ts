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

const OURS_LINE = {
  "ours/acme-flow/assembly-line.yaml": "line:\n  id: acme-flow\n",
};

const UNREADABLE = "has a floor-collection.yaml that cannot be read";

async function exportInto(files: Record<string, string>) {
  const target = directoryWith(files);
  const printed: string[] = [];
  const exitCode = await packExportMain([target], (line) => printed.push(line));

  return {
    target,
    outcome: { exitCode, printed, files: readBack(target, files) },
  };
}

function readBack(root: string, files: Record<string, string>) {
  return Object.fromEntries(
    Object.keys(files).map((path) => [
      path,
      readFileSync(join(root, path), "utf8"),
    ]),
  );
}

function refused(
  target: string,
  reason: string,
  files: Record<string, string>,
) {
  return {
    exitCode: 1,
    printed: [`[lore] ${target} ${reason}; refusing to export into it`],
    files,
  };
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

  it("exits 1 and leaves floor-collection.yaml with groups ours, stock and ours/acme-flow/assembly-line.yaml unchanged", async () => {
    const files = {
      "floor-collection.yaml": "groups:\n  - ours\n  - stock\n",
      ...OURS_LINE,
    };

    const { target, outcome } = await exportInto(files);

    expect(outcome).toEqual(refused(target, "is a client pack", files));
  });

  it("exits 1 and leaves the target unchanged when its floor-collection.yaml holds invalid YAML", async () => {
    const files = { "floor-collection.yaml": "groups: [ours\n", ...OURS_LINE };

    const { target, outcome } = await exportInto(files);

    expect(outcome).toEqual(refused(target, UNREADABLE, files));
  });

  it("exits 1 and leaves the target unchanged when its floor-collection.yaml is a directory", async () => {
    const files = {
      "floor-collection.yaml/groups.yaml": "- ours\n",
      ...OURS_LINE,
    };

    const { target, outcome } = await exportInto(files);

    expect(outcome).toEqual(refused(target, UNREADABLE, files));
  });

  it("exports into a target whose floor-collection.yaml has no groups", async () => {
    const target = directoryWith({
      "floor-collection.yaml": "host_keys:\n  - execution_mode\n",
    });

    const exitCode = await packExportMain([target], () => {});

    expect({
      exitCode,
      readme: existsSync(join(target, "README.md")),
    }).toEqual({ exitCode: 0, readme: true });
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
