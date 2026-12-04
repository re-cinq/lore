import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import {
  addedLines,
  changelogProblem,
  unreleasedEntries,
} from "./check-sdk-changelog.mjs";

const SCRIPT = resolve("scripts/ci/check-sdk-changelog.mjs");
const CHANGELOG = `# Changelog

## [Unreleased]

### Added

- \`runs.cancel\` cancels a run.

## [1.0.0] - 2026-12-10

### Added

- The client.
`;
const ENTRY = "- `runs.cancel` cancels a run.";

test("reads the one entry under Unreleased and none of release 1.0.0", () => {
  assert.deepEqual(unreleasedEntries(CHANGELOG), [ENTRY]);
});

test("reads no entry from a changelog with no Unreleased section", () => {
  assert.deepEqual(unreleasedEntries("# Changelog\n\n## [1.0.0]\n\n- x\n"), []);
});

test("reads the added lines of a diff, without its file header", () => {
  const diff = `--- a/libs/sdk/CHANGELOG.md\n+++ b/libs/sdk/CHANGELOG.md\n@@ -5,0 +6 @@\n+${ENTRY}\n context\n-removed`;

  assert.deepEqual(addedLines(diff), [ENTRY]);
});

test("passes a change to lore-client.ts that adds an Unreleased entry", () => {
  assert.equal(
    changelogProblem({
      changed: ["libs/sdk/src/lore-client.ts", "libs/sdk/CHANGELOG.md"],
      added: [ENTRY],
      changelog: CHANGELOG,
    }),
    null,
  );
});

test("fails a change to lore-client.ts and the generated contract with no entry, naming the first file and how many more", () => {
  assert.equal(
    changelogProblem({
      changed: [
        "libs/sdk/src/lore-client.ts",
        "libs/sdk/src/generated/contract.ts",
        "apps/lore-api/openapi.json",
      ],
      added: [],
      changelog: CHANGELOG,
    }),
    "libs/sdk/src/lore-client.ts and 1 more changed what @re-cinq/lore-sdk ships, but libs/sdk/CHANGELOG.md has no new entry under [Unreleased]",
  );
});

test("fails a change whose only new changelog line is under release 1.0.0", () => {
  assert.equal(
    changelogProblem({
      changed: ["libs/sdk/src/routes.ts"],
      added: ["- The client."],
      changelog: CHANGELOG,
    }),
    "libs/sdk/src/routes.ts changed what @re-cinq/lore-sdk ships, but libs/sdk/CHANGELOG.md has no new entry under [Unreleased]",
  );
});

test("asks no entry of a change to SDK tests, fixtures, examples and the README alone", () => {
  assert.equal(
    changelogProblem({
      changed: [
        "libs/sdk/src/lore-client.test.ts",
        "libs/sdk/src/fake/seed.fixtures.ts",
        "libs/sdk/examples/station/my-station.ts",
        "libs/sdk/README.md",
        "libs/shared/src/index.ts",
      ],
      added: [],
      changelog: CHANGELOG,
    }),
    null,
  );
});

test("the SDK's own changelog follows Keep a Changelog 1.1.0 and has entries under Unreleased", () => {
  const changelog = readFileSync("libs/sdk/CHANGELOG.md", "utf8");

  assert.deepEqual(
    {
      names: changelog.includes("https://keepachangelog.com/en/1.1.0/"),
      unreleased: /^## \[Unreleased\]$/m.test(changelog),
      entries: unreleasedEntries(changelog).length > 0,
    },
    { names: true, unreleased: true, entries: true },
  );
});

test("a pull request runs the check against its base branch as the sdk-changelog job, on full history", () => {
  const { jobs } = parse(
    readFileSync(".github/workflows/pr-checks.yml", "utf8"),
  );
  const [checkout, check] = jobs["sdk-changelog"].steps;

  assert.deepEqual(
    {
      on: jobs["sdk-changelog"].if,
      depth: checkout.with["fetch-depth"],
      base: check.env.BASE_REF,
      run: check.run,
    },
    {
      on: "github.event_name == 'pull_request'",
      depth: 0,
      base: "${{ github.base_ref }}",
      run: 'node scripts/ci/check-sdk-changelog.mjs "origin/${BASE_REF}"',
    },
  );
});

function git(dir, ...args) {
  return execFileSync(
    "git",
    ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { encoding: "utf8" },
  );
}

function repoWith(changelog) {
  const dir = mkdtempSync(join(tmpdir(), "lore-changelog-"));

  mkdirSync(join(dir, "libs/sdk/src"), { recursive: true });
  writeFileSync(join(dir, "libs/sdk/CHANGELOG.md"), CHANGELOG);
  writeFileSync(
    join(dir, "libs/sdk/src/routes.ts"),
    "export const ROUTES = 1;\n",
  );
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "checkout", "-q", "-b", "change");
  writeFileSync(
    join(dir, "libs/sdk/src/routes.ts"),
    "export const ROUTES = 2;\n",
  );
  writeFileSync(join(dir, "libs/sdk/CHANGELOG.md"), changelog);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "change");

  return dir;
}

function checked(dir) {
  const { status, stdout } = spawnSync(process.execPath, [SCRIPT, "main"], {
    cwd: dir,
    encoding: "utf8",
  });

  rmSync(dir, { recursive: true });

  return [status, stdout];
}

test("run as a command, exits 1 naming routes.ts for a branch that changed it since main with no entry, and 0 once the entry is added", () => {
  const entry = CHANGELOG.replace(ENTRY, `${ENTRY}\n- The routes count two.`);

  assert.deepEqual(
    [checked(repoWith(CHANGELOG)), checked(repoWith(entry))],
    [
      [
        1,
        "[lore] libs/sdk/src/routes.ts changed what @re-cinq/lore-sdk ships, but libs/sdk/CHANGELOG.md has no new entry under [Unreleased]\n",
      ],
      [0, "[lore] the SDK changelog covers this change\n"],
    ],
  );
});
