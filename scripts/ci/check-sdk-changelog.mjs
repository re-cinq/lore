#!/usr/bin/env node
// Fails a pull request that changes what @re-cinq/lore-sdk ships without an
// entry under [Unreleased] in libs/sdk/CHANGELOG.md (specs/lore-sdk FR-032).
//
//   check-sdk-changelog.mjs <base ref>
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CHANGELOG = "libs/sdk/CHANGELOG.md";
const SHIPPED = /^libs\/sdk\/src\/(?!.*\.(test|fixtures)\.ts$)/;

/** The entries under `## [Unreleased]`, up to the next release heading. */
export function unreleasedEntries(changelog) {
  const [, rest = ""] = changelog.split(/^## \[Unreleased\].*$/m);
  const [unreleased] = rest.split(/^## /m);

  return unreleased.split("\n").filter((line) => /^\s*- \S/.test(line));
}

/** The lines a unified diff adds, without their `+`. */
export function addedLines(diff) {
  return diff
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1));
}

/** Why the change needs a changelog entry it does not have, or null. */
export function changelogProblem({ changed, added, changelog }) {
  const shipped = changed.filter((file) => SHIPPED.test(file));
  const unreleased = unreleasedEntries(changelog);

  if (shipped.length === 0 || added.some((line) => unreleased.includes(line))) {
    return null;
  }

  return `${shipped[0]}${shipped.length > 1 ? ` and ${shipped.length - 1} more` : ""} changed what @re-cinq/lore-sdk ships, but ${CHANGELOG} has no new entry under [Unreleased]`;
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const range = `${process.argv[2]}...HEAD`;
  const problem = changelogProblem({
    changed: git("diff", "--name-only", range).split("\n").filter(Boolean),
    added: addedLines(git("diff", range, "--", CHANGELOG)),
    changelog: readFileSync(CHANGELOG, "utf8"),
  });

  console.log(`[lore] ${problem ?? "the SDK changelog covers this change"}`);
  process.exitCode = problem === null ? 0 : 1;
}
