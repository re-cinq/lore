#!/usr/bin/env node
// Stamps a release tag's version into a package manifest before it is built
// and published (ADR-045, amendment of 2026-12-04; specs/npx-install FR-028).
//
//   stamp <package dir> <tag>   writes the version; prints `skip` and `dist_tag`
//                               as step outputs. RELEASED holds what
//                               `npm view <name> versions --json` printed.
//   check <package dir> <tag>   fails when the manifest and the tag differ.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const TAG = /^v(\d+\.\d+\.\d+)$/;

/** `1.2.3` for the tag `v1.2.3`; any other tag is not a release this publishes. */
export function versionOf(tag) {
  const version = TAG.exec(tag)?.[1];

  if (version === undefined) {
    throw new Error(`${tag} is not a release tag: expected vX.Y.Z`);
  }

  return version;
}

function parts(version) {
  return version.split(".").map(Number);
}

function isBelow(version, other) {
  const [mine, theirs] = [parts(version), parts(other)];
  const differing = mine.findIndex((part, index) => part !== theirs[index]);

  return differing !== -1 && mine[differing] < theirs[differing];
}

/** The released versions from what `npm view <name> versions --json` printed: a list, or one version as a string. Its 404 is a package never published; any other answer (an error, nothing at all) stops the release, since a guessed empty list would publish an old line as `latest`. */
export function releasedFrom(answer) {
  const parsed = JSON.parse(answer.trim() || "null");

  if (parsed?.error?.code === "E404") {
    return [];
  }

  if (typeof parsed !== "string" && !Array.isArray(parsed)) {
    throw new Error(
      `npm did not answer with the released versions: ${answer.trim() || "nothing"}`,
    );
  }

  return [parsed].flat().filter((version) => TAG.test(`v${version}`));
}

/** `latest` only for the highest version released so far; a patch of an older line is `release-X.Y`. */
export function distTagOf(version, released) {
  const [major, minor] = parts(version);

  return released.some((other) => isBelow(version, other))
    ? `release-${major}.${minor}`
    : "latest";
}

/** The manifest text with `version` as its version, every other byte kept. */
export function stamped(manifest, version) {
  const current = JSON.parse(manifest).version;

  return manifest.replace(`"version": "${current}"`, `"version": "${version}"`);
}

/** Why the manifest must not be published under `tag`, or null when they agree. */
export function mismatch(manifest, tag) {
  const { name, version } = JSON.parse(manifest);

  return version === versionOf(tag)
    ? null
    : `${name} is at ${version} but the tag is ${tag}: stamp the manifest from the tag before publishing`;
}

function stamp(file, tag, answer) {
  const version = versionOf(tag);
  const released = releasedFrom(answer);

  writeFileSync(file, stamped(readFileSync(file, "utf8"), version));

  return [
    `skip=${released.includes(version)}`,
    `dist_tag=${distTagOf(version, released)}`,
  ].join("\n");
}

function check(file, tag) {
  const problem = mismatch(readFileSync(file, "utf8"), tag);

  if (problem !== null) {
    throw new Error(problem);
  }

  return `${file} matches ${tag}`;
}

/** Runs one command of this script; answers what it prints. */
export function run([command, dir, tag], env) {
  const file = join(dir ?? "", "package.json");

  if (command === "stamp") {
    return stamp(file, tag, env.RELEASED ?? "");
  }

  if (command === "check") {
    return check(file, tag);
  }
  throw new Error(
    "usage: stamp-npm-version.mjs stamp|check <package dir> <tag>",
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(run(process.argv.slice(2), process.env));
  } catch (error) {
    console.error(`[lore] ${error.message}`);
    process.exitCode = 1;
  }
}
