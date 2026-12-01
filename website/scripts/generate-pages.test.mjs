import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PAGES } from "./pages.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const GUIDE_FILES = [
  "docs/install",
  "docs/github-setup.md",
  "deploy/install/README.md",
];
const OUTS = PAGES.map((page) => page.out);

/**
 * Runs the real generator on a copy of the guides and answers how it ended.
 * `handWritten` are pages put under the site's docs folder first, by path;
 * `guideSuffix` is text added to the end of one guide, by its repository path.
 */
function generate({ handWritten = {}, guideSuffix = {} } = {}) {
  // The real path: the generator names pages by where the script really is, and a temporary folder is often a link.
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "lore-pages-")));
  const docs = join(repo, "website/src/content/docs");

  try {
    for (const path of GUIDE_FILES) {
      cpSync(join(HERE, "../..", path), join(repo, path), { recursive: true });
    }
    cpSync(HERE, join(repo, "website/scripts"), { recursive: true });

    for (const [path, text] of Object.entries(handWritten)) {
      mkdirSync(dirname(join(docs, path)), { recursive: true });
      writeFileSync(join(docs, path), text);
    }

    for (const [path, text] of Object.entries(guideSuffix)) {
      appendFileSync(join(repo, path), text);
    }

    const run = spawnSync(
      "node",
      [join(repo, "website/scripts/generate-pages.mjs")],
      { encoding: "utf8" },
    );

    return {
      status: run.status,
      stdout: run.stdout.trim().split("\n"),
      stderr: run.stderr.replaceAll(`${docs}/`, ""),
      written: OUTS.filter((out) => existsSync(join(docs, out))),
    };
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

test("the pages build writes every page it lists, says so, and ends with 0 on the guides as they are", () => {
  assert.deepEqual(
    generate({ handWritten: { "extra.md": "see example.com" } }),
    {
      status: 0,
      stdout: OUTS.map((out) => `[lore] wrote ${out}`),
      stderr: "",
      written: OUTS,
    },
  );
});

test("the pages build stops with 1, naming the page and the name, when a page written by hand carries a private name", () => {
  const run = generate({
    handWritten: { "extra.md": "see lore.gcp.re-cinq.com" },
  });

  assert.deepEqual(
    [run.status, run.stderr],
    [
      1,
      "[lore] private names on a public page:\nextra.md: gcp\\.re-cinq\\.com\n",
    ],
  );
});

test("the pages build scans a page in a folder of its own, and an .mdx page", () => {
  const run = generate({
    handWritten: {
      "start/nested.md": "the cluster is internal-cluster",
      "index.mdx": "project re-cinq-internal",
    },
  });

  assert.deepEqual(
    [run.status, run.stderr.split("\n").slice(1, -1).sort()],
    [1, ["index.mdx: re-cinq-internal", "start/nested.md: internal-cluster"]],
  );
});

test("the pages build stops when a guide itself carries a private name, naming the page made from it", () => {
  const run = generate({
    guideSuffix: { "docs/install/gke.md": "\nSee lore-security for more.\n" },
  });

  assert.deepEqual(
    [run.status, run.stderr.split("\n")[1]],
    [1, "install/gke.md: lore-security"],
  );
});

test("the pages build stops with 1 and writes no page when a guide uses Markdown it cannot read, naming the guide and the line", () => {
  const run = generate({
    guideSuffix: { "docs/install/gke.md": "\nA title\n=======\n" },
  });

  assert.deepEqual(
    [run.status, run.written, run.stderr.replace(/gke\.md:\d+/, "gke.md:N")],
    [
      1,
      [],
      "[lore] the guides use Markdown the pages cannot be made from:\ndocs/install/gke.md:N: a heading underlined with = or -: write it with #\n",
    ],
  );
});
