import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const SCRIPT = "scripts/ci/publish-pack.sh";
const LORE_SHA = "0123456789abcdef0123456789abcdef01234567";
const IDENTITY = {
  GIT_AUTHOR_NAME: "seed",
  GIT_AUTHOR_EMAIL: "seed@example.test",
  GIT_COMMITTER_NAME: "seed",
  GIT_COMMITTER_EMAIL: "seed@example.test",
};

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...IDENTITY },
  }).trim();
}

function filesIn(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }

  return root;
}

const KEPT = {
  ".github/workflows/pack-lint.yml": "name: pack-lint\n",
  LICENSE: "Apache\n",
};

/** A real bare repository whose main holds the given files, the way the shared pack repository does. */
function sharedRepository(files) {
  const base = mkdtempSync(join(tmpdir(), "publish-pack-"));
  const bare = join(base, "shared.git");
  const seed = join(base, "seed");

  git(base, "init", "--bare", "--initial-branch=main", bare);
  git(base, "init", "--initial-branch=main", seed);
  filesIn(seed, { ...KEPT, ...files });
  git(seed, "add", "-A");
  git(seed, "commit", "-m", "seed");
  git(seed, "push", bare, "main");

  return { bare, base };
}

function exportOf(base, files) {
  return filesIn(mkdtempSync(join(base, "export-")), files);
}

function publish(bare, exportDir, ...extraArgs) {
  const result = spawnSync(
    "bash",
    [SCRIPT, exportDir, LORE_SHA, ...extraArgs],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PACK_REPO_URL: `file://${bare}`,
        LORE_COMMIT_SUBJECT: "Fix the review prompt",
        GH_TOKEN: "",
      },
    },
  );

  return { status: result.status, output: result.stdout + result.stderr };
}

const mainOf = (bare) => git(bare, "rev-parse", "main");

test("pushes one commit carrying Lore-Commit: <sha> when a file changed", () => {
  const { bare, base } = sharedRepository({ "README.md": "old\n" });
  const before = mainOf(bare);

  const { status } = publish(bare, exportOf(base, { "README.md": "new\n" }));

  assert.deepEqual(
    {
      status,
      commitsAdded: git(bare, "rev-list", "--count", `${before}..main`),
      message: git(bare, "log", "-1", "--format=%B", "main"),
      author: git(bare, "log", "-1", "--format=%an", "main"),
      readme: git(bare, "show", "main:README.md"),
    },
    {
      status: 0,
      commitsAdded: "1",
      message: `Lore 012345678: Fix the review prompt\n\nLore-Commit: ${LORE_SHA}`,
      author: "github-actions[bot]",
      readme: "new",
    },
  );
});

test("pushes nothing when the export equals main", () => {
  const { bare, base } = sharedRepository({ "README.md": "same\n" });
  const before = mainOf(bare);

  const { status, output } = publish(
    bare,
    exportOf(base, { "README.md": "same\n" }),
  );

  assert.deepEqual(
    {
      status,
      head: mainOf(bare),
      said: output.includes("[lore] pack unchanged"),
    },
    { status: 0, head: before, said: true },
  );
});

test("deletes a file main holds and the export lacks", () => {
  const { bare, base } = sharedRepository({
    "README.md": "x\n",
    "old-line/pipeline.yaml": "line: {}\n",
  });

  publish(
    bare,
    exportOf(base, {
      "README.md": "x\n",
      "new-line/pipeline.yaml": "line: {}\n",
    }),
  );

  assert.deepEqual(
    git(bare, "ls-tree", "-r", "--name-only", "main").split("\n"),
    [
      ".github/workflows/pack-lint.yml",
      "LICENSE",
      "README.md",
      "new-line/pipeline.yaml",
    ],
  );
});

test("replaces code-review/pipeline.yaml on main with code-review/assembly-line.yaml", () => {
  const { bare, base } = sharedRepository({
    "code-review/pipeline.yaml": "line: {}\n",
  });

  publish(
    bare,
    exportOf(base, { "code-review/assembly-line.yaml": "line: {}\n" }),
  );

  assert.deepEqual(
    git(bare, "ls-tree", "-r", "--name-only", "main", "code-review").split(
      "\n",
    ),
    ["code-review/assembly-line.yaml"],
  );
});

test("keeps .github/workflows/pack-lint.yml from main", () => {
  const { bare, base } = sharedRepository({ "README.md": "x\n" });

  publish(bare, exportOf(base, { "README.md": "y\n" }));

  assert.equal(
    git(bare, "show", "main:.github/workflows/pack-lint.yml"),
    "name: pack-lint",
  );
});

test("pushes tag v1.3.0 on a commit whose parent is main's head and leaves main where it was", () => {
  const { bare, base } = sharedRepository({ "README.md": "old\n" });
  const before = mainOf(bare);

  const { status } = publish(
    bare,
    exportOf(base, { "README.md": "tagged\n" }),
    "--tag",
    "v1.3.0",
  );

  assert.deepEqual(
    {
      status,
      parent: git(bare, "rev-parse", "v1.3.0^"),
      readme: git(bare, "show", "v1.3.0:README.md"),
      keptLicense: git(bare, "show", "v1.3.0:LICENSE"),
      main: mainOf(bare),
    },
    {
      status: 0,
      parent: before,
      readme: "tagged",
      keptLicense: "Apache",
      main: before,
    },
  );
});

test("accepts v1.3.0 again when the tag holds the same tree", () => {
  const { bare, base } = sharedRepository({ "README.md": "old\n" });
  const exportDir = exportOf(base, { "README.md": "tagged\n" });

  publish(bare, exportDir, "--tag", "v1.3.0");
  const tagged = git(bare, "rev-parse", "v1.3.0");

  const { status } = publish(bare, exportDir, "--tag", "v1.3.0");

  assert.deepEqual(
    { status, tag: git(bare, "rev-parse", "v1.3.0") },
    { status: 0, tag: tagged },
  );
});

test("refuses v1.3.0 when the tag already holds another tree", () => {
  const { bare, base } = sharedRepository({ "README.md": "old\n" });

  publish(bare, exportOf(base, { "README.md": "first\n" }), "--tag", "v1.3.0");
  const tagged = git(bare, "rev-parse", "v1.3.0");

  const { status, output } = publish(
    bare,
    exportOf(base, { "README.md": "second\n" }),
    "--tag",
    "v1.3.0",
  );

  assert.deepEqual(
    {
      status,
      said: output.includes("[lore] tag v1.3.0 already holds another tree"),
      tag: git(bare, "rev-parse", "v1.3.0"),
    },
    { status: 1, said: true, tag: tagged },
  );
});
