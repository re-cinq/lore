#!/usr/bin/env node
// Lore test-command interface -- `list_files`. Prints, as a JSON array, the
// repo-relative test files of every traced package. `list` asks vitest for every
// test of 1,200 files and takes over ten minutes; `lore-code-trace affected` only
// needs the file names, which git already knows. Plain node + git: it runs before
// any npm install.
import { execFileSync } from "node:child_process";
import { PKGS, SCOPE } from "./trace-packages.mjs";

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

const tracked = execFileSync(
  "git",
  ["ls-files", "--", ...PKGS.map((pkg) => `${pkg}/${SCOPE}`)],
  { encoding: "utf-8" },
)
  .split("\n")
  .filter((path) => TEST_FILE.test(path));

process.stdout.write(JSON.stringify(tracked));
