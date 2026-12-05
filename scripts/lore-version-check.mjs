#!/usr/bin/env node
// lore-version-check.mjs — run by the SessionStart hook lore-merge-settings.js installs.
// Prints one line when this laptop's Lore is behind, and nothing otherwise. Never fails a
// session: no install record, no npm, offline or a slow answer all print nothing.
// An npx install (~/.lore/installed.json) is compared with npm's newest release. An
// install built in a checkout has no such file and is still compared with the build
// deployed on lore-api, until lore_update goes (specs/npx-install FR-023).

import { execFile, execFileSync } from "node:child_process";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const LORE_DIR = join(homedir(), ".re-cinq", "lore");
const MARKER = join(homedir(), ".lore", "mcp-build-head");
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

/** `relation` is "ahead" when the latest build is an ancestor of the built one, "behind" when it is not, "unknown" when the checkout lacks a commit. */
export function behindLine(built, latest, relation) {
  const current = !built || !latest || built.startsWith(latest);

  if (current || relation === "ahead") {
    return "";
  }

  return `[lore] Your Lore MCP is behind the deployed version (${built.slice(0, 7)} → ${latest}). Ask Claude to run lore_update.`;
}

function gitConfig(key) {
  try {
    return execFileSync("git", ["config", "--global", key], {
      encoding: "utf8",
    }).trim();
  } catch {
    return "";
  }
}

async function latestBuild() {
  const url = process.env.LORE_API_URL || gitConfig("lore.api-url");
  const token = process.env.LORE_INGEST_TOKEN || gitConfig("lore.ingest-token");

  if (!url || !token) {
    return null;
  }
  const response = await fetch(`${url}/api/versions`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  return response.ok ? ((await response.json()).latest?.build ?? null) : null;
}

function relationOf(built, latest) {
  try {
    execFileSync(
      "git",
      ["-C", LORE_DIR, "merge-base", "--is-ancestor", latest, built],
      {
        stdio: "ignore",
      },
    );

    return "ahead";
  } catch (err) {
    return err.status === 1 ? "behind" : "unknown";
  }
}

async function checkoutLine() {
  const built = readFileSync(MARKER, "utf8").trim();
  const latest = await latestBuild();

  return latest ? behindLine(built, latest, relationOf(built, latest)) : "";
}

async function main() {
  const installed = installedVersion();
  const line = installed
    ? await releaseLine(installed.version)
    : await checkoutLine();

  if (line) {
    console.log(line);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch(() => {});
}
