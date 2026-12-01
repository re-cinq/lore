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
