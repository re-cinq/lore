import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const NL = String.fromCharCode(10);
const CR = String.fromCharCode(13);
const TAB = String.fromCharCode(9);
const POSITIVE_INT = new RegExp("^[1-9][0-9]*$");

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = fileURLToPath(
  new URL("./list-agent-models.mjs", import.meta.url),
);

function parseModelCounts(stdout) {
  const lines = stdout
    .trimEnd()
    .split(NL)
    .map((line) => (line.endsWith(CR) ? line.slice(0, -1) : line))
    .filter(Boolean);

  if (lines[0] === ["model", "agents"].join(TAB)) {
    lines.shift();
  }

  const counts = {};

  for (const line of lines) {
    const parts = line.split(TAB);

    assert.equal(
      parts.length,
      2,
      `Expected "<model><TAB><agents>" line, got: ${JSON.stringify(line)}`,
    );
    assert.match(
      parts[1],
      POSITIVE_INT,
      `Expected positive integer agent count for ${parts[0]}, got: ${JSON.stringify(parts[1])}`,
    );
    counts[parts[0]] = Number(parts[1]);
  }

  return counts;
}

test("prints model<TAB>agents counts for top-level agent md files in a fixture folder", () => {
  const fixtureDir = mkdtempSync(join(tmpdir(), "lore-list-agent-models-"));

  try {
    writeFileSync(
      join(fixtureDir, "alpha.md"),
      [
        "---",
        "# comment",
        "model: claude-sonnet-5-5",
        "timeout_minutes: 10",
        "---",
        "Prompt",
        "",
      ].join(NL),
    );
    writeFileSync(
      join(fixtureDir, "beta.md"),
      ["---", "model: claude-sonnet-5-5", "---", "Prompt", ""].join(NL),
    );
    writeFileSync(
      join(fixtureDir, "gamma.md"),
      [
        "---",
        "model: claude-opus-5-5",
        "prices:",
        "  claude-opus-5-5:",
        "    input_per_million: 15",
        "---",
        "Prompt",
        "",
      ].join(NL),
    );
    writeFileSync(
      join(fixtureDir, "delta.md"),
      ["---", "model: gemini-4-argon", "---", "Prompt", ""].join(NL),
    );
    writeFileSync(
      join(fixtureDir, "no-model.md"),
      ["---", "timeout_minutes: 5", "---", "Prompt", ""].join(NL),
    );
    writeFileSync(
      join(fixtureDir, "ignored.txt"),
      ["---", "model: ignored-txt", "---", ""].join(NL),
    );
    mkdirSync(join(fixtureDir, "skills"));
    writeFileSync(
      join(fixtureDir, "skills", "nested.md"),
      ["---", "model: ignored-nested", "---", ""].join(NL),
    );

    const { status, stdout, stderr } = spawnSync(
      "node",
      [scriptPath, fixtureDir],
      { encoding: "utf8" },
    );

    assert.equal(
      status,
      0,
      `Expected scripts/list-agent-models.mjs to exit 0, got ${status}: ${stdout} ${stderr}`,
    );
    assert.deepEqual(parseModelCounts(stdout), {
      "claude-sonnet-5-5": 2,
      "claude-opus-5-5": 1,
      "gemini-4-argon": 1,
    });
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});

test("defaults to libs/shared/src/agent-defaults when invoked without arguments", () => {
  const defaultsDir = join(repoRoot, "libs", "shared", "src", "agent-defaults");
  const topLevelMdCount = readdirSync(defaultsDir).filter((name) =>
    name.endsWith(".md"),
  ).length;

  const { status, stdout, stderr } = spawnSync("node", [scriptPath], {
    cwd: repoRoot,
    encoding: "utf8",
  });

  assert.equal(
    status,
    0,
    `Expected scripts/list-agent-models.mjs to exit 0, got ${status}: ${stdout} ${stderr}`,
  );

  const counts = parseModelCounts(stdout);
  const totalAgents = Object.values(counts).reduce(
    (sum, count) => sum + count,
    0,
  );

  assert.equal(totalAgents, topLevelMdCount);
  assert.ok(counts["claude-sonnet-5-5"] > 0);
  assert.ok(counts["claude-opus-5-5"] > 0);
  assert.equal(counts["claude-haiku-5-5"], undefined);
});

test("refuses a directory that does not exist with a non-zero exit and no table", () => {
  const fixtureDir = mkdtempSync(join(tmpdir(), "lore-list-agent-models-"));
  const missingDir = join(fixtureDir, "does-not-exist");

  try {
    const { status, stdout } = spawnSync("node", [scriptPath, missingDir], {
      encoding: "utf8",
    });

    assert.notEqual(status, 0, `Expected a non-zero exit, got ${status}`);
    assert.equal(stdout, "");
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});
