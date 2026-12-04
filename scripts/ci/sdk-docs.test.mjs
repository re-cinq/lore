import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestLore } from "@re-cinq/lore-sdk/testing";
import { parse } from "yaml";
import { CONTRACT } from "../../libs/sdk/dist/generated/contract.js";
import { checkExamples, examplesIn } from "../../website/scripts/examples.mjs";

const SECTION = "website/src/content/docs/sdk";
const PAGES = [
  "install",
  "context",
  "memory",
  "runs",
  "loops",
  "plans-and-tickets",
  "issues",
  "errors",
  "versioning",
  "testing",
];

function read(path) {
  return readFileSync(path, "utf8");
}

function callsOf(holder, views) {
  return Object.entries(views).flatMap(([view, methods]) =>
    Object.keys(methods).map((method) => `${holder}.${view}.${method}`),
  );
}

const lore = createTestLore();
const CALLS = [
  ...callsOf("repo", lore.project("acme/payments")),
  ...callsOf("lore", lore),
];
const SCOPE_ROWS = read(`${SECTION}/install.md`)
  .split("\n")
  .filter((row) => /^\| `(?:repo|lore)\./.test(row))
  .map((row) => row.split("|").slice(1, -1))
  .map((cells) => cells.map((cell) => cell.trim().replaceAll("`", "")));

test("the install page gives every route the SDK calls the scope the contract gives it, and the line start its own token", () => {
  const stated = Object.fromEntries(
    SCOPE_ROWS.map(([, route, scope]) => [
      route,
      scope === "the line-start token" ? null : scope,
    ]),
  );

  assert.deepEqual(stated, CONTRACT.scopes);
});

test("the install page's scope table names every call of the client, and no call the client lacks", () => {
  const stated = SCOPE_ROWS.flatMap(([calls]) => calls.split(", "));

  assert.deepEqual(stated.toSorted(), CALLS.toSorted());
});

test("the install page says a token is created at POST /api/tokens with the scopes it needs", () => {
  const install = read(`${SECTION}/install.md`);

  assert.match(install, /created by an administrator, at `POST \/api\/tokens`/);
  assert.match(install, /"scopes": \["read", "write"\]/);
});

test("the site writes the SDK reference under sdk/reference from the entries the manifest exports, and lists it last in the SDK sidebar", () => {
  const config = read("website/astro.config.mjs");

  assert.match(
    config,
    /starlightTypeDoc\(\{\s*entryPoints: sdkEntryPoints\(\),[\s\S]*?output: "sdk\/reference",/,
  );
  assert.match(config, /"sdk\/testing",\s*typeDocSidebarGroup,/);
  assert.match(
    read("website/.gitignore"),
    /^src\/content\/docs\/sdk\/reference\/$/m,
  );
});

test("the website-build check of a pull request installs the website's own packages, with no root install, and builds the site", () => {
  const { jobs } = parse(read(".github/workflows/pr-checks.yml"));
  const rows = jobs.checks.strategy.matrix.include.filter(
    (row) => row.name === "website-build",
  );

  assert.deepEqual(rows, [
    {
      name: "website-build",
      skip_on_draft: true,
      install: "npm ci --prefix website",
      test: "npm run build --prefix website",
    },
  ]);
});

test("the SDK section holds a page per view group, for errors and for versions, each in the site's sidebar", () => {
  const sidebar = read("website/astro.config.mjs");
  const missing = PAGES.filter(
    (page) =>
      !read(`${SECTION}/${page}.md`).startsWith("---\ntitle: ") ||
      !sidebar.includes(`"sdk/${page}"`),
  );

  assert.deepEqual(missing, []);
});

test("every call of the client is made in an example of the SDK section", () => {
  const examples = PAGES.flatMap((page) =>
    examplesIn(read(`${SECTION}/${page}.md`)),
  )
    .map((example) => example.code)
    .join("\n");
  const unshown = CALLS.map((call) => call.slice(call.indexOf("."))).filter(
    (call) => !examples.includes(`${call}(`),
  );

  assert.deepEqual(unshown, []);
});

test("an example that calls memory.writes, which the SDK does not have, fails the check naming its page and line", () => {
  const docs = mkdtempSync(join(tmpdir(), "sdk-docs-"));
  const page = [
    "# Memory",
    "",
    "```ts",
    'import { LoreClient } from "@re-cinq/lore-sdk";',
    "",
    'await LoreClient.fromEnv().memory.writes({ key: "k", value: "v" });',
    "```",
  ].join("\n");

  writeFileSync(join(docs, "memory.md"), page);

  try {
    const { examples, problems } = checkExamples([docs]);

    assert.equal(examples, 1);
    assert.equal(problems.length, 1);
    assert.match(
      problems[0],
      /memory\.md:6: Property 'writes' does not exist on type/,
    );
  } finally {
    rmSync(docs, { recursive: true, force: true });
  }
});

test("the check's command exits 1 naming memory.md line 3 for an example that reads a property the client lacks, and 0 for the SDK section", () => {
  const docs = mkdtempSync(join(tmpdir(), "sdk-docs-"));
  const command = "website/scripts/check-examples.mjs";

  writeFileSync(
    join(docs, "memory.md"),
    '```ts\nimport { LoreClient } from "@re-cinq/lore-sdk";\nLoreClient.fromEnv().graph;\n```\n',
  );

  try {
    const broken = spawnSync("node", [command, docs], { encoding: "utf8" });
    const section = spawnSync("node", [command], { encoding: "utf8" });

    assert.equal(broken.status, 1);
    assert.match(
      broken.stderr,
      /examples that do not compile:\n.*memory\.md:3: Property 'graph' does not exist/,
    );
    assert.equal(section.status, 0);
    assert.match(
      section.stdout,
      /\[lore\] \d+ TypeScript examples compile against the SDK/,
    );
  } finally {
    rmSync(docs, { recursive: true, force: true });
  }
});

test("two pages with a broken example each give two problems, each naming its own page, an .mdx page among them", () => {
  const docs = mkdtempSync(join(tmpdir(), "sdk-docs-"));
  const reading = (property) =>
    `\`\`\`ts\nimport { LoreClient } from "@re-cinq/lore-sdk";\nLoreClient.fromEnv().${property};\n\`\`\`\n`;

  writeFileSync(join(docs, "memory.mdx"), reading("graph"));
  writeFileSync(join(docs, "runs.md"), `# Runs\n\n${reading("flows")}`);

  try {
    const { examples, problems } = checkExamples([docs]);
    const sorted = problems.toSorted();

    assert.equal(examples, 2);
    assert.equal(sorted.length, 2);
    assert.match(sorted[0], /memory\.mdx:3: Property 'graph' does not exist/);
    assert.match(sorted[1], /runs\.md:5: Property 'flows' does not exist/);
  } finally {
    rmSync(docs, { recursive: true, force: true });
  }
});

test("a page with no TypeScript example passes the check with nothing read", () => {
  const docs = mkdtempSync(join(tmpdir(), "sdk-docs-"));

  writeFileSync(join(docs, "install.md"), "```bash\nnpm install\n```\n");

  try {
    assert.deepEqual(checkExamples([docs]), { examples: 0, problems: [] });
  } finally {
    rmSync(docs, { recursive: true, force: true });
  }
});

test("a broken example in a folder under the section, where the build writes the reference, is not read", () => {
  const docs = mkdtempSync(join(tmpdir(), "sdk-docs-"));

  mkdirSync(join(docs, "reference"));
  writeFileSync(
    join(docs, "reference", "paths.md"),
    "```ts\nconst broken: = 1;\n```\n",
  );

  try {
    assert.deepEqual(checkExamples([docs]), { examples: 0, problems: [] });
  } finally {
    rmSync(docs, { recursive: true, force: true });
  }
});

test("the pack layout reference, the developer and platform engineer guides and CLAUDE.md point to the SDK and its pages", () => {
  const guides = [
    "docs/using-lore/pack-layout-reference.md",
    "docs/using-lore/developer.md",
    "docs/using-lore/platform-engineer.md",
    "CLAUDE.md",
  ];
  const silent = guides.filter((guide) => {
    const text = read(guide);

    return !(
      text.includes("@re-cinq/lore-sdk") &&
      (text.includes("https://re-cinq.github.io/lore/sdk/install/") ||
        text.includes("website/src/content/docs/sdk/"))
    );
  });

  assert.deepEqual(silent, []);
});
