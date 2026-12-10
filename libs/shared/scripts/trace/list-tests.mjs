#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { anchorHashOf } from "../../dist/domain/anchor-hash.js";
import { bindDescriptorsToSpecLinks } from "../../dist/work/spec-trace/bind-descriptors-to-spec-links.js";
import { resolveTestLines } from "../../dist/work/spec-trace/resolve-test-lines.js";
import { PKGS, SCOPE } from "./trace-packages.mjs";

const ROOT = process.cwd(); // manifest cwd == repo root
const HERE = dirname(fileURLToPath(import.meta.url));

// lore-code-trace sets LORE_LIST_FROM_STDIN=1 when a change narrowed the run to
// some test files and writes them on stdin, one repo-relative path per line, as
// run_many gets them. Only their packages are listed and, in each, only those
// files collected: the whole suite took 15-18 minutes in CI. Without the flag
// (a full ingest, lore_list_tests) every test is listed, as before.
const SELECTED =
  process.env.LORE_LIST_FROM_STDIN === "1"
    ? readFileSync(0, "utf-8").split("\n").filter(Boolean)
    : null;

function selectedIn(pkg) {
  return SELECTED?.filter((file) => file.startsWith(`${pkg}/`));
}

function listPkg(pkg) {
  const dir = mkdtempSync(join(tmpdir(), "lore-trace-list-"));
  const jsonPath = join(dir, "list.json");
  const files = selectedIn(pkg);
  const filesArgs = [];

  if (files) {
    const filesPath = join(dir, "files.json");

    writeFileSync(filesPath, JSON.stringify(files));
    filesArgs.push(filesPath);
  }

  try {
    execFileSync(
      process.execPath,
      [join(HERE, "list-worker.mjs"), ROOT, pkg, SCOPE, jsonPath, ...filesArgs],
      {
        cwd: join(ROOT, pkg),
        encoding: "utf-8",
        maxBuffer: 128 * 1024 * 1024,
        stdio: ["ignore", "ignore", "ignore"],
      },
    );

    return JSON.parse(readFileSync(jsonPath, "utf-8"));
  } catch (err) {
    // A package with no matching tests, or a genuine list failure, contributes
    // nothing — but say so, never drop a package silently.
    console.warn(
      `[trace] list: ${pkg} contributed no tests (${err instanceof Error ? err.message : String(err)})`,
    );

    return [];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Read every spec markdown so inline `([validated by](test.ts#Lline))` links can
// stamp a `spec` anchor onto the descriptor of the test they name — turning each
// run into live `validated_by`/`violated` graph signal (ADR-023). A repo with no
// specs/ dir simply binds nothing.
function readSpecSources(root) {
  let entries;

  try {
    entries = readdirSync(join(root, "specs"), {
      recursive: true,
      encoding: "utf-8",
    });
  } catch {
    return [];
  }

  return entries
    .filter((rel) => rel.endsWith(".md"))
    .map((rel) => ({
      path: `specs/${rel}`.replaceAll("\\", "/"),
      content: readFileSync(join(root, "specs", rel), "utf-8"),
    }));
}

// Stamp the content hash of each test's declaration line so a hashed spec link
// binds it even when the link's `#Lnn` has gone stale. An unhashable line, or a
// descriptor with no valid `startLine`, stays unstamped and binds by line range.
function withAnchorHash(descriptor, lines) {
  const { startLine } = descriptor;

  if (
    descriptor.anchorHash !== undefined ||
    !Number.isInteger(startLine) ||
    startLine < 1 ||
    startLine > lines.length
  ) {
    return descriptor;
  }
  const anchorHash = anchorHashOf(lines[startLine - 1]);

  return anchorHash === null ? descriptor : { ...descriptor, anchorHash };
}

function resolveLines(descriptors) {
  const byFile = new Map();

  for (const descriptor of descriptors) {
    const group =
      byFile.get(descriptor.file) ??
      byFile.set(descriptor.file, []).get(descriptor.file);

    group.push(descriptor);
  }
  const resolved = [];

  for (const [file, group] of byFile) {
    try {
      const content = readFileSync(join(ROOT, file), "utf-8");
      const lines = content.split("\n");

      resolved.push(
        ...resolveTestLines(content, group).map((descriptor) =>
          withAnchorHash(descriptor, lines),
        ),
      );
    } catch {
      resolved.push(...group); // unreadable file — leave its descriptors line-blind
    }
  }

  return resolved;
}

const descriptors = bindDescriptorsToSpecLinks(
  resolveLines(
    PKGS.filter((pkg) => !SELECTED || selectedIn(pkg).length > 0).flatMap(
      listPkg,
    ),
  ),
  readSpecSources(ROOT),
);
const anchored = descriptors.filter(
  (descriptor) => descriptor.spec !== undefined,
);
const multi = anchored.filter((descriptor) => Array.isArray(descriptor.spec));

console.warn(
  `[trace] list: ${anchored.length} descriptor(s) anchored to statements (${multi.length} multi-statement).`,
);
process.stdout.write(JSON.stringify(descriptors));
