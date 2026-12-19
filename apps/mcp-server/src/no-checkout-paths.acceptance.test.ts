import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { PACKAGE_ROOT, whilePacking } from "./test-pack.js";

interface PackedEntry {
  path: string;
}

function readTextPackageFiles(stdout: string): Map<string, string> {
  const [report] = JSON.parse(stdout) as [{ files: PackedEntry[] }];
  const loaded = new Map<string, string>();

  for (const entry of report.files) {
    if (isTextPackageFile(entry.path)) {
      loaded.set(
        entry.path,
        readFileSync(join(PACKAGE_ROOT, entry.path), "utf8"),
      );
    }
  }

  return loaded;
}

const TEXT_PACK_EXTENSIONS = /\.(?:js|mjs|cjs|sh|md|yaml|yml|json|txt)$/;

function isTextPackageFile(path: string): boolean {
  return (
    path.startsWith("assets/bin/") ||
    TEXT_PACK_EXTENSIONS.test(path) ||
    path === "LICENSE"
  );
}

function disallowedCheckoutLines(path: string, content: string): string[] {
  const lines = content
    .split("\n")
    .filter((line) => line.includes(".re-cinq/lore"));

  if (path === "assets/bin/lore-doctor.sh") {
    return lines.filter(
      (line) =>
        !line.includes('if [ -d "$HOME/.re-cinq/lore" ]') &&
        !line.includes("can be deleted"),
    );
  }

  return lines;
}

describe("FR-024: packaged @re-cinq/lore-mcp carries no checkout reads", () => {
  let packedContents: Map<string, string> = new Map();

  beforeAll(() => {
    const pack = whilePacking(() => {
      const run = spawnSync("npm", ["pack", "--dry-run", "--json"], {
        cwd: PACKAGE_ROOT,
        encoding: "utf8",
      });

      if (run.status === 0) {
        packedContents = readTextPackageFiles(run.stdout);
      }

      return run;
    });

    expect(pack.status, pack.stderr).toBe(0);
  }, 120_000);

  it("ships no packaged file naming ~/.re-cinq/lore outside setup migration and the doctor delete hint", () => {
    const offenders: Array<{ path: string; lines: string[] }> = [];

    for (const [path, content] of packedContents) {
      const bad = disallowedCheckoutLines(path, content);

      if (bad.length > 0) {
        offenders.push({ path, lines: bad });
      }
    }

    expect(offenders).toEqual([]);
  });

  it("ships lore-help/SKILL.md comparing skills against ~/.lore/installed.json instead of scripts/install.sh", () => {
    const loreHelp =
      packedContents.get("assets/skills/lore-help/SKILL.md") ?? "";

    expect({
      hasInstalledJson: loreHelp.includes("~/.lore/installed.json"),
      hasStaleCheck: loreHelp.includes("STALE "),
      hasInstallSh: loreHelp.includes("scripts/install.sh"),
      hasLegacyCheckout: loreHelp.includes(".re-cinq/lore"),
    }).toEqual({
      hasInstalledJson: true,
      hasStaleCheck: true,
      hasInstallSh: false,
      hasLegacyCheckout: false,
    });
  });
});
