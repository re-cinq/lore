#!/usr/bin/env node
// lore-version-check.mjs — run by the SessionStart hook lore-merge-settings.js installs.
// Prints one line when this laptop's Lore is behind, and nothing otherwise. Never fails a
// session: no install record, no npm, offline or a slow answer all print nothing.
// The install record (~/.lore/installed.json) is compared with npm's newest release;
// without one there is nothing to compare (specs/npx-install FR-023).

import { execFile } from "node:child_process";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const INSTALLED = join(homedir(), ".lore", "installed.json");
const NEWER_RELEASE_SEEN = join(homedir(), ".lore", "newer-release-seen");
const TIMEOUT_MS = 3000;

// The session that first sees a release is the one whose launcher is fetching it: the line waits for a later session.
export const SETTLE_MS = 10 * 60 * 1000;
const RELEASE = /^(\d+)\.(\d+)\.(\d+)$/;

/** True when `newest` is a release above the release `installed`; false for anything that is not `X.Y.Z`, a `-dev` build included. */
export function isAbove(newest, installed) {
  const above = RELEASE.exec(newest ?? "");
  const below = RELEASE.exec(installed ?? "");

  if (!above || !below) {
    return false;
  }
  const differing = [1, 2, 3].find((part) => above[part] !== below[part]);

  return differing
    ? Number(above[differing]) > Number(below[differing])
    : false;
}

/** `sighting` is the newer release an earlier session start recorded and when, or null. */
export function releaseBehindLine({ installed, newest, sighting, now }) {
  const settled =
    sighting?.version === newest && now - sighting.at >= SETTLE_MS;

  return isAbove(newest, installed) && settled
    ? `[lore] Lore ${newest} is out and this laptop still runs ${installed}. Restart Claude Code; if the line stays, run: npx -y @re-cinq/lore-mcp@latest setup`
    : "";
}

function installedVersion() {
  try {
    return {
      version: JSON.parse(readFileSync(INSTALLED, "utf8")).version ?? "",
    };
  } catch (err) {
    return err.code === "ENOENT" ? null : { version: "" };
  }
}

async function newestRelease() {
  const { stdout } = await promisify(execFile)(
    process.env.LORE_NPM || "npm",
    ["view", "@re-cinq/lore-mcp", "version"],
    { timeout: TIMEOUT_MS, encoding: "utf8" },
  );

  return stdout.trim();
}

function sightingOf() {
  try {
    return {
      version: readFileSync(NEWER_RELEASE_SEEN, "utf8").trim(),
      at: statSync(NEWER_RELEASE_SEEN).mtimeMs,
    };
  } catch {
    return null;
  }
}

async function releaseLine(installed) {
  if (!RELEASE.test(installed)) {
    return "";
  }
  const newest = await newestRelease();

  if (!RELEASE.test(newest)) {
    return "";
  }
  const sighting = sightingOf();

  if (!isAbove(newest, installed)) {
    rmSync(NEWER_RELEASE_SEEN, { force: true });

    return "";
  }

  if (sighting?.version !== newest) {
    writeFileSync(NEWER_RELEASE_SEEN, `${newest}\n`);
  }

  return releaseBehindLine({ installed, newest, sighting, now: Date.now() });
}

async function main() {
  const installed = installedVersion();
  const line = installed ? await releaseLine(installed.version) : "";

  if (line) {
    console.log(line);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch(() => {});
}
