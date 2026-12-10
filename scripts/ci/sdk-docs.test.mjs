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
import { join, relative } from "node:path";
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
  "git",
  "errors",
  "versioning",
  "testing",
];

function read(path) {
  return readFileSync(path, "utf8");
}

// A view's member is a call, or a group of calls such as `git.pulls`.
function callsOf(holder, views) {
  return Object.entries(views).flatMap(([name, member]) =>
    typeof member === "function"
      ? [`${holder}.${name}`]
      : callsOf(`${holder}.${name}`, member),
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

test("the named examples of one page import each other, and a name another page uses does not clash", () => {
  const docs = mkdtempSync(join(tmpdir(), "sdk-docs-"));
  const config =
    '```ts title="src/config.ts"\nexport const limit: number = 5;\n```\n';
  const user = [
    '```ts title="src/poller.ts"',
    'import { limit } from "./config.js";',
    "",
    "export const doubled: string = limit;",
    "```",
  ].join("\n");

  writeFileSync(join(docs, "example.md"), `${config}\n${user}\n`);
  writeFileSync(join(docs, "other.md"), config);

  try {
    const { examples, problems } = checkExamples([docs]);

    assert.equal(examples, 3);
    assert.equal(problems.length, 1);
    assert.match(
      problems[0],
      /example\.md:8: Type 'number' is not assignable to type 'string'/,
    );
  } finally {
    rmSync(docs, { recursive: true, force: true });
  }
});

test("an example whose title leaves the page's folder fails the check and is not compiled", () => {
  const docs = mkdtempSync(join(tmpdir(), "sdk-docs-"));

  writeFileSync(
    join(docs, "example.md"),
    '```ts title="../../escape.ts"\nconst broken: = 1;\n```\n',
  );

  try {
    assert.deepEqual(checkExamples([docs]), {
      examples: 0,
      problems: [
        `${relative(process.cwd(), join(docs, "example.md"))}:1: an example's title must be a .ts file inside the example's folder: ../../escape.ts`,
      ],
    });
  } finally {
    rmSync(docs, { recursive: true, force: true });
  }
});

const GUIDE = "website/src/content/docs/station-services";
const EXAMPLE = "libs/sdk/examples/station";

function blocksOf(page, language) {
  return [
    ...read(page).matchAll(
      new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, "g"),
    ),
  ].map((match) => match[1]);
}

test("the quick guide's station, seed and line are the files of the SDK's example, which the sdk-studio check runs", () => {
  const guide = `${GUIDE}/local-setup.md`;

  assert.deepEqual(
    {
      station: blocksOf(guide, "ts"),
      seed: blocksOf(guide, "json"),
      line: blocksOf(guide, "yaml"),
    },
    {
      station: [read(`${EXAMPLE}/my-station.ts`)],
      seed: [read(`${EXAMPLE}/seed.json`)],
      line: [read(`${EXAMPLE}/pack/issue-summary/assembly-line.yaml`)],
    },
  );
});

test("the quick guide is the first page the overview sends a reader to, and covers every part from what you need to when it does not work", () => {
  const next = read(`${GUIDE}/overview.md`).split("## Next\n")[1];
  const headings = read(`${GUIDE}/local-setup.md`)
    .split("\n")
    .filter((line) => line.startsWith("## "));

  assert.match(
    next.trimStart(),
    /^1\. \[Build a station on your machine\]\(\/lore\/station-services\/local-setup\/\)/,
  );
  assert.deepEqual(headings, [
    "## 1. What you need",
    "## 2. A folder with a line",
    "## 3. The station",
    "## 4. Start floor studio",
    "## 5. Start the fake Lore",
    "## 6. Run the station",
    "## 7. Run the line",
    "## 8. Point it at another Lore",
    "## 9. Ship it",
    "## When it does not work",
  ]);
});

function partOf(page, heading) {
  return read(page).split(`${heading}\n`)[1].split("\n## ")[0];
}

test("the check's command, given no folder, compiles the examples of the station-services pages together with the SDK section's", () => {
  const command = spawnSync("node", ["website/scripts/check-examples.mjs"], {
    encoding: "utf8",
  });
  const guide = checkExamples([GUIDE]).examples;
  const both = checkExamples([SECTION, GUIDE]).examples;

  assert.ok(guide > 0);
  assert.equal(
    command.stdout,
    `[lore] ${both} TypeScript examples compile against the SDK\n`,
  );
});

test("the quick guide starts floor studio on the pack, the fake Lore from seed.json and the station, each with one command", () => {
  const commands = blocksOf(`${GUIDE}/local-setup.md`, "bash").join("");

  assert.match(commands, /^npx @re-cinq\/floor-studio \.\/pack$/m);
  assert.match(commands, /^npx @re-cinq\/lore-sdk fake --seed seed\.json$/m);
  assert.match(
    commands,
    /^node --env-file=pack\/\.floor-studio\/floor\.env my-station\.ts$/m,
  );
});

test("the quick guide points the station at a local stack or the real Lore with a read token, and warns that a token that can write files real issues", () => {
  const part = partOf(
    `${GUIDE}/local-setup.md`,
    "## 8. Point it at another Lore",
  );

  assert.match(
    part,
    /\| a Lore stack on your machine \| `http:\/\/localhost:3001` \|/,
  );
  assert.match(
    part,
    /\| your real Lore \| its address \| a token with the `read` scope only \|/,
  );
  assert.match(
    part,
    /A test run with a token that can write files real issues in real repositories/,
  );
});

test("the quick guide's shipping part sends a reader to the create page and to the start-a-line page", () => {
  const part = partOf(`${GUIDE}/local-setup.md`, "## 9. Ship it");

  assert.match(part, /\]\(\/lore\/station-services\/create\/\)/);
  assert.match(part, /\]\(\/lore\/station-services\/start-a-line\/\)/);
});

test("the quick guide's troubleshooting covers a visit nobody claims, a refused token, a Gemini agent and a line that fans out", () => {
  const part = partOf(`${GUIDE}/local-setup.md`, "## When it does not work");

  assert.match(part, /\| The visit waits and the station does nothing \|/);
  assert.match(part, /answered 401: invalid token/);
  assert.match(part, /on a Gemini model, which floor studio cannot run yet/);
  assert.match(part, /A node of the line fans out/);
});

test("the overview, the create page and the complete example use LoreClient.fromEnv() and parse no address by hand, and the example's one fetch labels an issue", () => {
  const without = ["overview", "create", "example"].filter(
    (page) => !read(`${GUIDE}/${page}.md`).includes("LoreClient.fromEnv()"),
  );
  const fetches = blocksOf(`${GUIDE}/example.md`, 'ts title="[^"]*"').filter(
    (code) => code.includes("fetch("),
  );

  const parsers = ["overview", "create", "example"].filter((page) =>
    /new RegExp|= \/\^/.test(read(`${GUIDE}/${page}.md`)),
  );

  assert.deepEqual(without, []);
  assert.deepEqual(parsers, []);
  assert.equal(fetches.length, 1);
  assert.match(fetches[0], /issues\/\$\{issueNumber\}\/labels/);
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

const MIGRATION_NOTE =
  "website/src/content/docs/station-services/migrate-to-the-sdk.md";
const MOVED_CALLS = CALLS.filter((call) =>
  /^(repo\.(issues|git)\.|lore\.(blobs\.|projects\.organisation$|runs\.(bag|list|visits|answerVisit)$))/.test(
    call,
  ),
);

test("the migration note maps a floor or GitHub call to every issue, git, blob and visit call of the client, and names no call the client lacks", () => {
  const named = [
    ...read(MIGRATION_NOTE).matchAll(/`((?:repo|lore)\.[A-Za-z.]+)\(/g),
  ].map(([, call]) => call);

  assert.deepEqual(
    {
      unmapped: MOVED_CALLS.filter((call) => !named.includes(call)),
      unknown: named.filter((call) => !CALLS.includes(call)),
    },
    { unmapped: [], unknown: [] },
  );
});

test("the migration note says the worker of floor-station still takes FLOOR_SERVICE_TOKEN and that a station stores bytes with tools.produce", () => {
  const note = read(MIGRATION_NOTE);

  assert.deepEqual(
    [
      "`@re-cinq/floor-station` still takes `FLOOR_SERVICE_TOKEN`",
      "a station stores bytes with `tools.produce`",
    ].filter((sentence) => !note.includes(sentence)),
    [],
  );
});
