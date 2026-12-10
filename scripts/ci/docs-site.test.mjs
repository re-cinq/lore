import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { parse } from "yaml";
import { PAGES } from "../../website/scripts/pages.mjs";

// The documentation site (website/) states facts about this repository on pages
// written by hand. These tests hold the statements that name a job, a weight or
// a message to the file they describe, so the page fails here when the file moves on.
const DOCS = "website/src/content/docs";
const WORKFLOWS = ".github/workflows";
const LORE_API_TEMPLATES = "deploy/chart/charts/lore-api-helm/templates";

function read(path) {
  return readFileSync(path, "utf8");
}

function workflow(file) {
  return parse(read(`${WORKFLOWS}/${file}`));
}

/** The rows of the first Markdown table under a line of the page, as arrays of cell texts without backticks. */
function tableAfter(page, line) {
  const rows = page.slice(page.indexOf(line)).split("\n").slice(1);
  const start = rows.findIndex((row) => row.startsWith("|"));
  const end = rows.findIndex((row, i) => i > start && !row.startsWith("|"));

  return rows
    .slice(start + 2, end)
    .map((row) => row.split("|").slice(1, -1))
    .map((cells) => cells.map((cell) => cell.trim().replaceAll("`", "")));
}

/** The weight of the last hook a chart template declares: the Job, which each of these files declares after what it needs. */
function lastHookWeight(path) {
  return [...read(path).matchAll(/hook-weight"?: "(-?\d+)"/g)].at(-1)[1];
}

const HOW_IT_WORKS = read(`${DOCS}/argo-cd/how-it-works.md`);

test("the Argo CD page lists the jobs of every build workflow as the workflow files declare them", () => {
  const stated = Object.fromEntries(
    tableAfter(HOW_IT_WORKS, "The jobs of each workflow").map(
      ([file, jobs]) => [file, jobs.split(", ")],
    ),
  );
  const declared = Object.fromEntries(
    readdirSync(WORKFLOWS)
      .filter((file) => /^build-.*\.yml$/.test(file))
      .map((file) => [file, Object.keys(workflow(file).jobs)]),
  );

  assert.deepEqual(stated, declared);
});

test("the Argo CD page names, for each build workflow, the values key its deploy job writes", () => {
  const rows = tableAfter(
    HOW_IT_WORKS,
    "## How image tags get into the values file",
  );
  const written = rows.map(([file, , key]) => {
    const text = read(`${WORKFLOWS}/${file}`);
    const subchart = key.split(".")[0];

    return key.startsWith("lore-api.floor.agentImage")
      ? text.includes('."lore-api".floor.agentImage')
      : key === `${subchart}.image.tag` &&
          text.includes(`bump-image-tag.sh ${subchart} `);
  });

  assert.deepEqual([rows.length, written], [5, [true, true, true, true, true]]);
});

test("the Argo CD page gives each hook Job the weight its chart template declares", () => {
  const stated = Object.fromEntries(
    tableAfter(HOW_IT_WORKS, "### Hooks on every sync")
      .filter(([order]) => order.includes("weight"))
      .map(([order, job]) => [job, order.match(/weight (-?\d+)/)[1]]),
  );

  assert.deepEqual(stated, {
    "lore-db-ownership-reconciler": lastHookWeight(
      "deploy/chart/charts/lore-db-helm/templates/ownership-reconciler-job.yaml",
    ),
    "lore-api-upgrade-check": lastHookWeight(
      `${LORE_API_TEMPLATES}/upgrade-check-job.yaml`,
    ),
    "lore-api-upgrade-cleanup": lastHookWeight(
      `${LORE_API_TEMPLATES}/upgrade-cleanup-job.yaml`,
    ),
    "lore-ui-migrate": lastHookWeight(
      "deploy/chart/charts/ui-helm/templates/migrate-job.yaml",
    ),
  });
});

test("the release page lists the jobs of the release workflow in its order", () => {
  const stated = tableAfter(
    read(`${DOCS}/argo-cd/configuration.md`),
    "## What the release workflow does",
  ).map(([job]) => job);

  assert.deepEqual(stated, Object.keys(workflow("release.yml").jobs));
});

test("the organizations pages quote the chart's refusals as the chart helper words them", () => {
  const helper = read(`${LORE_API_TEMPLATES}/_lore.tpl`);
  const page = read(`${DOCS}/organizations/configure.md`);
  const quoted = [
    "GITHUB_ORGS (global.github.orgs) must contain GITHUB_ORG (global.github.org), the main organization:",
    ": the two must agree; set the organization in global.github.org only",
    "but global.github.orgs is not set: the organizations are set in global.github only; move the list to global.github.orgs",
    ": the two must agree; set the list in global.github.orgs only",
  ];

  assert.deepEqual(
    quoted.filter((text) => !(helper.includes(text) && page.includes(text))),
    [],
  );
});

test("the organizations pages quote the upgrade check and the start-up log as the code words them", () => {
  const page = read(`${DOCS}/organizations/checks.md`);
  const code = [
    "apps/lore-api/src/work/auth/upgrade-check.ts",
    "apps/lore-api/src/work/auth/upgrade-check-listed-orgs.ts",
    "apps/lore-api/src/work/auth/upgrade-check-probe.ts",
    "apps/lore-api/src/app/app-startup-checks.ts",
  ]
    .map(read)
    .join("\n");
  const quoted = [
    "GITHUB_ORGS must contain GITHUB_ORG (the primary organization)",
    "installation lacks the Members (read) permission",
    "listing the App's installations failed with",
    "is listed in GITHUB_ORGS and the App is not installed there",
    "the App's installation is suspended",
    "has an active installation",
    "neither GITHUB_ORGS nor GITHUB_ORG names an organization: the recorded installations were left alone",
    "installation lacks required permission",
    "App has no webhook URL configured",
  ];

  assert.deepEqual(
    quoted.filter((text) => !(code.includes(text) && page.includes(text))),
    [],
  );
});

test("the site's README names every folder of pages, hand-written or generated, and no other", () => {
  const generated = [...new Set(PAGES.map((page) => page.out.split("/")[0]))];
  const tracked = readdirSync(DOCS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => !generated.includes(name));
  const rows = tableAfter(
    read("website/README.md"),
    "## Where the pages come from",
  );
  const folders = (kind) =>
    rows
      .filter(([name, source]) => name.endsWith("/") && source.startsWith(kind))
      .map(([name]) => name.slice(0, -1))
      .sort();

  assert.deepEqual(
    {
      handWritten: folders("Written by hand"),
      generated: folders("Generated"),
    },
    { handWritten: tracked.sort(), generated: generated.sort() },
  );
});

test("every path the site's README names from the root of the repository exists, apart from what a build makes", () => {
  const made = ["website/dist"];
  const named = [
    ...read("website/README.md").matchAll(
      /`((?:website|scripts|docs|deploy|\.github)\/[^`\s]*)`/g,
    ),
  ].map((match) => match[1]);

  assert.deepEqual(
    [named.length > 8, named.filter((path) => !existsSync(path))],
    [true, made.filter((path) => named.includes(path))],
  );
});

test("the docs workflow checks out without credentials, builds website/ on Node 22, and deploys one run at a time with the Pages permissions on the deploy job alone", () => {
  const { permissions, concurrency, jobs } = workflow("docs.yml");
  const [checkout, build] = jobs.build.steps;
  const [deploy] = jobs.deploy.steps;
  const action = (step) => step.uses.split("@")[0];

  assert.deepEqual(
    {
      workflow: [permissions, concurrency],
      build: [
        jobs.build.permissions,
        jobs.build.steps.length,
        action(checkout),
        checkout.with,
        action(build),
        build.with,
      ],
      deploy: [
        jobs.deploy.needs,
        jobs.deploy.permissions,
        jobs.deploy.environment.name,
        jobs.deploy.steps.length,
        action(deploy),
      ],
    },
    {
      workflow: [
        { contents: "read" },
        { group: "pages", "cancel-in-progress": false },
      ],
      build: [
        undefined,
        2,
        "actions/checkout",
        { "persist-credentials": false },
        "withastro/action",
        { path: "./website", "node-version": 22 },
      ],
      deploy: [
        "build",
        { pages: "write", "id-token": "write" },
        "github-pages",
        1,
        "actions/deploy-pages",
      ],
    },
  );
});

test("the upgrades index lists every upgrade guide, and each of them is a page of the site", () => {
  const guides = readdirSync("docs/install")
    .filter((file) => /^upgrade-.+-to-.+\.md$/.test(file))
    .sort();
  const index = read("docs/install/upgrades.md");
  const sources = PAGES.map((page) => page.source);

  assert.deepEqual(
    {
      some: guides.length > 0,
      indexIsAPage: sources.includes("docs/install/upgrades.md"),
      notListed: guides.filter((file) => !index.includes(`](${file})`)),
      notAPage: guides.filter(
        (file) => !sources.includes(`docs/install/${file}`),
      ),
    },
    { some: true, indexIsAPage: true, notListed: [], notAPage: [] },
  );
});

test("the upgrade pages come in the order index, upgrade guides, reference", () => {
  const upgrade = PAGES.filter((page) => page.out.startsWith("upgrade/"))
    .sort((a, b) => a.order - b.order)
    .map((page) => page.out);

  assert.deepEqual(
    [upgrade.at(0), upgrade.at(-1), new Set(upgrade).size],
    ["upgrade/index.md", "upgrade/helm.md", upgrade.length],
  );
});

test("the install pages hold the Flux guide after the tutorials, each at an order of its own counted from one", () => {
  const install = PAGES.filter((page) => page.out.startsWith("install/")).sort(
    (a, b) => a.order - b.order,
  );
  const flux = install.find((page) => page.source === "docs/install/flux.md");

  assert.deepEqual(
    {
      flux: [flux?.out, flux?.route, flux?.label],
      guideExists: existsSync("docs/install/flux.md"),
      orders: install.map((page) => page.order),
      afterTheTutorials: install
        .slice(0, install.indexOf(flux))
        .map((page) => page.out),
    },
    {
      flux: ["install/flux.md", "/install/flux/", "With Flux"],
      guideExists: true,
      orders: install.map((_, at) => at + 1),
      afterTheTutorials: [
        "install/index.md",
        "install/gke.md",
        "install/aks.md",
        "install/local.md",
      ],
    },
  );
});

/** Whether an address under the site's base is a page: one the generator makes, or one written by hand. */
function isPageOfTheSite(address) {
  const route = address.replace(/^\/lore/, "").replace(/#.*$/, "");
  const file = `${DOCS}${route.replace(/\/$/, "")}`;

  return (
    PAGES.some((page) => page.route === route) ||
    [".md", ".mdx", "/index.md", "/index.mdx"].some((end) =>
      existsSync(`${file}${end}`),
    )
  );
}

test("every link in a generated page's introduction lands on a page of the site, the install introduction's Flux link among them", () => {
  const linksOf = (intro) =>
    [...intro.matchAll(/\]\((\/lore\/[^)]*)\)/g)].map((match) => match[1]);
  const introductions = PAGES.filter((page) => page.intro);
  const install = PAGES.find((page) => page.out === "install/index.md");

  assert.deepEqual(
    {
      dead: introductions.flatMap((page) =>
        linksOf(page.intro)
          .filter((address) => !isPageOfTheSite(address))
          .map((address) => `${page.out}: ${address}`),
      ),
      installLinksFlux: linksOf(install.intro).includes("/lore/install/flux/"),
    },
    { dead: [], installLinksFlux: true },
  );
});

/** The anchor a Markdown heading gets: lower case, punctuation dropped, spaces to hyphens. */
function anchorOf(heading) {
  return heading
    .replace(/^#+ /, "")
    .toLowerCase()
    .replace(/[^a-z0-9 _-]/g, "")
    .replaceAll(" ", "-");
}

/** The text of the guide from one `## ` heading up to the next one. */
function sectionOf(guide, heading) {
  const rest = guide.slice(guide.indexOf(`\n${heading}\n`) + 1);
  const end = rest.indexOf("\n## ");

  return end < 0 ? rest : rest.slice(0, end);
}

/** The guide a customer follows from 1.3.0. */
const UPGRADE_GUIDE = "docs/install/upgrade-1.3.0-to-2.3.0.md";

/** Whether a line sits inside a fenced code block. */
function inFence(lines, index) {
  return (
    lines.slice(0, index).filter((line) => line.trimStart().startsWith("```"))
      .length %
      2 ===
    1
  );
}

/** The lines of a page that are prose, numbered: outside fenced code, with inline code taken out. */
function proseLines(page) {
  const lines = page.split("\n");

  return lines.map((line, index) => [
    index + 1,
    inFence(lines, index) || line.trimStart().startsWith("```")
      ? ""
      : line.replace(/`[^`]*`/g, "``"),
  ]);
}

/** Words of a report on a test run. A guide states what the product does; it does not tell how it was tried. */
const REPORT_LANGUAGE =
  /\bwe |\bour |in the run\b|in our runs|was measured|measured on|test install|did not try|was not run|not verified|send us|not (?:yet |been )*tested|untested|not yet (?:run|proven)|has not been run|was not tried|unproven|rehears/i;

test("the upgrade guide stays short: 200 lines, three sentences to a paragraph, four columns to a table", () => {
  const lines = read(UPGRADE_GUIDE).trimEnd().split("\n");
  const prose = lines.filter(
    (line, index) =>
      line !== "" &&
      !/^(#|\||```|\s|- |\d+\. )/.test(line) &&
      !inFence(lines, index),
  );

  assert.deepEqual(
    {
      tooLong: lines.length > 200 ? lines.length : 0,
      longParagraphs: prose.filter(
        (line) => (line.match(/[.!?](\s|$)/g) ?? []).length > 3,
      ),
      wideTables: lines.filter(
        (line) => line.startsWith("|") && line.split("|").length - 2 > 4,
      ),
      dashes: lines.filter((line) => line.includes("—")),
    },
    { tooLong: 0, longParagraphs: [], wideTables: [], dashes: [] },
  );
});

test("the upgrade guide carries its sections in order, and every relative link lands on a file and a heading that exist", () => {
  const page = read(UPGRADE_GUIDE);
  const headings = page.split("\n").filter((line) => line.startsWith("## "));
  const anchorsOf = (path) =>
    new Set(
      read(path)
        .split("\n")
        .filter((line) => /^#{1,4} /.test(line))
        .map(anchorOf),
    );
  const links = [...page.matchAll(/\]\(([^)\s]+)\)/g)]
    .map(([, target]) => target)
    .filter((target) => !/^[a-z]+:/.test(target));
  const dead = links.filter((target) => {
    const [file, anchor] = target.split("#");
    const path =
      file === ""
        ? UPGRADE_GUIDE
        : new URL(file, `file:///${UPGRADE_GUIDE}`).pathname.slice(1);

    return (
      !existsSync(path) ||
      (anchor !== undefined && !anchorsOf(path).has(anchor))
    );
  });

  assert.deepEqual(
    { headings, some: links.length > 5, dead },
    {
      headings: [
        "## Prerequisites",
        "## New Secrets",
        "## Changes to your values file",
        "## Upgrade with Argo CD",
        "## Upgrade with Helm",
        "## Verify the upgrade",
        "## If the upgrade stops",
        "## After the upgrade",
        "## Roll back",
      ],
      some: true,
      dead: [],
    },
  );
});

/** What release 2.3.0 needs beyond the Secrets of 1.3.0, and the file of the charts that reads or writes each. */
const NEW_SECRETS = [
  {
    namespace: "lore-stations",
    secret: "lore-station-token",
    key: "token",
    chart: "deploy/chart/charts/stations-helm/values.yaml",
  },
  {
    namespace: "lore-api",
    secret: "lore-api-station-token",
    key: "token",
    chart: "deploy/install/templates/secrets.yaml",
  },
  {
    namespace: "lore-api",
    secret: "lore-gateway-token",
    key: "token",
    chart: "deploy/install/templates/secrets.yaml",
  },
  {
    namespace: "lore-api",
    secret: "github-app-credentials",
    key: "webhook-secret",
    chart: "deploy/install/templates/secrets.yaml",
  },
  {
    namespace: "lore-floor",
    secret: "floor-api",
    key: "gatewaySigningKey",
    chart: "deploy/install/templates/secrets.yaml",
  },
];

test("the upgrade guide lists and creates the five new Secrets the charts name, and every version it names is 2.3.0", () => {
  const page = read(UPGRADE_GUIDE);
  const section = sectionOf(page, "## New Secrets");
  const plain = (cell) => cell.split(" (")[0].replaceAll("`", "");
  const listed = tableAfter(
    section,
    "Release 2.3.0 requires the following",
  ).map(
    ([secret, namespace, key]) =>
      `${plain(namespace)}/${plain(secret)}/${plain(key)}`,
  );
  const versionsIn = (text) =>
    [
      ...text.matchAll(
        /(?:--version |targetRevision: |version `|revision `)v?(\d+\.\d+\.\d+)/g,
      ),
    ].map(([, version]) => version);
  const rollback = sectionOf(page, "## Roll back");

  assert.deepEqual(
    {
      listed: listed.sort(),
      notInTheCharts: NEW_SECRETS.filter(
        ({ secret, key, chart }) =>
          !read(chart).includes(secret) ||
          (key !== "token" && !read(chart).includes(key)),
      ).map(({ secret, key }) => `${secret}/${key}`),
      notCreated: NEW_SECRETS.filter(
        ({ secret, namespace, key }) =>
          !new RegExp(
            `kubectl -n ${namespace} (create secret generic|patch secret) ${secret} [^\\n]*(\\\\\\n[^\\n]*)?${key}`,
          ).test(section),
      ).map(({ secret, key }) => `${secret}/${key}`),
      someVersions: versionsIn(page).length >= 4,
      otherVersions: versionsIn(page.replace(rollback, "")).filter(
        (version) => version !== "2.3.0",
      ),
      rollbackVersions: [...new Set(versionsIn(rollback))].sort(),
    },
    {
      listed: NEW_SECRETS.map(
        ({ secret, namespace, key }) => `${namespace}/${secret}/${key}`,
      ).sort(),
      notInTheCharts: [],
      notCreated: [],
      someVersions: true,
      otherVersions: [],
      rollbackVersions: ["1.3.0", "2.3.0"],
    },
  );
});

test("the upgrade guide quotes the refusals of the check before the upgrade as the code and charts word them", () => {
  const section = sectionOf(read(UPGRADE_GUIDE), "## If the upgrade stops");
  const quoted = {
    "is missing": "apps/lore-api/src/work/auth/upgrade-check-secrets.ts",
    "has no key": "apps/lore-api/src/work/auth/upgrade-check-secrets.ts",
    "must hold the same value":
      "apps/lore-api/src/work/auth/upgrade-check-secrets.ts",
    "is not set": "apps/lore-api/src/work/auth/upgrade-check.ts",
    "installation lacks the Members (read) permission":
      "apps/lore-api/src/work/auth/upgrade-check-probe.ts",
    "upgrade stopped to protect": "deploy/databases/templates/namespaces.yaml",
    "lore-api-upgrade-check":
      "deploy/chart/charts/lore-api-helm/templates/upgrade-check-job.yaml",
  };

  assert.deepEqual(
    Object.entries(quoted)
      .filter(
        ([text, path]) => !section.includes(text) || !read(path).includes(text),
      )
      .map(([text]) => text),
    [],
  );
});

/** Every hand-written page of the site. */
function handWrittenPages() {
  return readdirSync(DOCS, { recursive: true })
    .map(String)
    .filter((file) => /\.mdx?$/.test(file))
    .filter((file) => !PAGES.some((page) => page.out === file))
    .map((file) => `${DOCS}/${file}`);
}

test("each upgrade guide is in the index and the guide from 1.3.0 is a page of the site, linked from the install README, with the first address of the page sent to it", () => {
  const rows = read("docs/install/upgrades.md")
    .split("\n")
    .filter((line) => /^\| \d/.test(line));
  const helm = PAGES.find((page) => page.out === "upgrade/helm.md");
  const old = /upgrade-1\.3\.0-to-2\.1\.0|from-1-3-0-to-2-1-0\/[#)]/;
  const headings = new Set(
    read(UPGRADE_GUIDE)
      .split("\n")
      .filter((line) => /^#{1,4} /.test(line))
      .map(anchorOf),
  );

  assert.deepEqual(
    {
      rows: rows.map(
        (row) => /\]\((upgrade-[\d.]+-to-[\d.]+\.md)\)/.exec(row)?.[1],
      ),
      upgradePages: PAGES.filter((page) => page.out.startsWith("upgrade/"))
        .sort((a, b) => a.order - b.order)
        .map((page) => `${page.out}: ${page.label}`),
      readme: read("docs/install/README.md").includes(
        "(upgrade-1.3.0-to-2.3.0.md",
      ),
      referenceIntro: helm.intro.includes("/upgrade/from-1-3-0-to-2-3-0/"),
      sidebar: read("website/astro.config.mjs").includes('label: "Upgrades"'),
      stillNamingTheOldPage: [
        "docs/install/upgrades.md",
        "website/README.md",
        ...PAGES.map((page) => page.source),
        ...handWrittenPages(),
      ].filter((path) => old.test(read(path))),
      deadHeadings: ["website/scripts/pages.mjs", ...handWrittenPages()]
        .filter((path) => !path.startsWith(`${DOCS}/upgrade/`))
        .flatMap((path) =>
          [...read(path).matchAll(/from-1-3-0-to-2-3-0\/#([a-z0-9-]+)/g)]
            .filter(([, anchor]) => !headings.has(anchor))
            .map(([link]) => `${path}: ${link}`),
        ),
      oldPageIsGone: !existsSync("docs/install/upgrade-1.3.0-to-2.1.0.md"),
      oldAddress: read("website/astro.config.mjs").includes(
        '"/upgrade/from-1-3-0-to-2-1-0/": "/lore/upgrade/from-1-3-0-to-2-3-0/"',
      ),
    },
    {
      rows: ["upgrade-1.3.0-to-2.3.0.md", "upgrade-2.4.1-to-2.6.0.md"],
      upgradePages: [
        "upgrade/index.md: Upgrades",
        "upgrade/releases.md: What each release brings",
        "upgrade/from-1-3-0-to-2-3-0.md: From 1.3.0 to 2.3.0",
        "upgrade/from-2-4-1-to-2-6-0.md: From 2.4.1 to 2.6.0",
        "upgrade/helm.md: Reference: upgrade and rollback",
      ],
      readme: true,
      referenceIntro: true,
      sidebar: true,
      stillNamingTheOldPage: [],
      deadHeadings: [],
      oldPageIsGone: true,
      oldAddress: true,
    },
  );
});

test("the upgrade guide reads as a guide, not as a report on a test run", () => {
  assert.deepEqual(
    proseLines(read(UPGRADE_GUIDE))
      .filter(([, line]) => REPORT_LANGUAGE.test(line))
      .map(([number, line]) => `${number}: ${line.slice(0, 100)}`),
    [],
  );
});

/** Lines of published pages that still carry report language, each waiting for a decision on the claim it makes. */
const REPORT_LANGUAGE_LEFT = {};

test("no published page carries the words of a test report, apart from the lines listed as left", () => {
  const published = [
    ...new Set([...PAGES.map((page) => page.source), ...handWrittenPages()]),
  ];
  const left = (path) => REPORT_LANGUAGE_LEFT[path] ?? [];

  assert.deepEqual(
    {
      hits: published.flatMap((path) =>
        proseLines(read(path))
          .filter(([, line]) => REPORT_LANGUAGE.test(line))
          .filter(([, line]) => !left(path).some((text) => line.includes(text)))
          .map(([number, line]) => `${path}:${number}: ${line.slice(0, 100)}`),
      ),
      staleAllowance: Object.keys(REPORT_LANGUAGE_LEFT).flatMap((path) =>
        left(path)
          .filter((text) => !read(path).includes(text))
          .map((text) => `${path}: ${text}`),
      ),
    },
    { hits: [], staleAllowance: [] },
  );
});

const TUTORIALS = [
  "docs/install/aks.md",
  "docs/install/gke.md",
  "docs/install/local.md",
];

test("an install tutorial reads only Secrets the install chart writes", () => {
  const written = read("deploy/install/templates/secrets.yaml");
  const notWritten = TUTORIALS.flatMap((path) =>
    [...read(path).matchAll(/get secrets? +([a-z0-9-]+)/g)]
      .map((match) => match[1])
      .filter((name) => !written.includes(`"name" "${name}"`))
      .map((name) => `${path}: ${name}`),
  );

  assert.deepEqual(notWritten, []);
});

test("an install tutorial puts no gateway token into agent-secrets: the shipped agents ask for a token made for each run", () => {
  const agents = "libs/shared/src/agent-defaults";
  const namingTheHeader = readdirSync(agents)
    .filter((file) => file.endsWith(".md"))
    .filter((file) =>
      /headers_secret|lore-mcp-auth/.test(read(`${agents}/${file}`)),
    );
  const tutorialsWithIt = TUTORIALS.filter((path) =>
    /MCP_TOKEN|lore-mcp-auth-token|lore-mcp-auth\\?":/.test(read(path)),
  );

  assert.deepEqual(
    { namingTheHeader, tutorialsWithIt },
    { namingTheHeader: [], tutorialsWithIt: [] },
  );
});
