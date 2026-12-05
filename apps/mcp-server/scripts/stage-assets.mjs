#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const REPO_ROOT = resolve(PACKAGE_ROOT, "../..");
const ASSETS = join(PACKAGE_ROOT, "assets");
const VSIX = join(REPO_ROOT, "apps/vscode-extension/lore-vscode.vsix");

const BIN_SCRIPTS = {
  "lore-mcp": "lore-mcp-launcher.sh",
  "lore-merge-settings.js": "lore-merge-settings.js",
  "lore-version-check.mjs": "lore-version-check.mjs",
  "lore-statusline.sh": "lore-statusline.sh",
  "lore-status-cache.sh": "lore-status-cache.sh",
  "lore-doctor.sh": "lore-doctor.sh",
};

// Built before the folder is emptied: a build that fails leaves the last complete assets, not half of them.
execFileSync("npm", ["run", "package", "-w", "lore-vscode"], {
  cwd: REPO_ROOT,
  stdio: ["ignore", "ignore", "inherit"],
});

rmSync(ASSETS, { recursive: true, force: true });
mkdirSync(join(ASSETS, "bin"), { recursive: true });

cpSync(join(REPO_ROOT, ".claude/skills"), join(ASSETS, "skills"), {
  recursive: true,
});

for (const [installedName, script] of Object.entries(BIN_SCRIPTS)) {
  const staged = join(ASSETS, "bin", installedName);

  cpSync(join(REPO_ROOT, "scripts", script), staged);
  chmodSync(staged, 0o755);
}

cpSync(VSIX, join(ASSETS, "lore-vscode.vsix"));
