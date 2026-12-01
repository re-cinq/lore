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

test("an upgrade reference carries both tracks and the sections every step list ends in", () => {
  const guides = readdirSync("docs/install").filter(
    (file) =>
      /^upgrade-.+-to-.+\.md$/.test(file) &&
      `docs/install/${file}` !== SHORT_GUIDE,
  );
  const wanted = [
    "## Requirements before you upgrade",
    "### Check all requirements at once",
    "## What this page was checked against",
    "## Before you start",
    "## With Helm",
    "## With Argo CD",
    "## After the upgrade",
    "## Roll back",
  ];

  assert.deepEqual(
    guides.flatMap((file) =>
      wanted
        .filter(
          (heading) =>
            !read(`docs/install/${file}`).split("\n").includes(heading),
        )
        .map((heading) => `${file}: ${heading}`),
    ),
    [],
  );
});

const UPGRADE_GUIDE = "docs/install/upgrade-1.3.0-to-2.1.0.md";

/** The page a customer follows: short, with every detail a link into the reference above. */
const SHORT_GUIDE = "docs/install/upgrade-1.3.0-to-2.2.0.md";

/** The links of a page into another file, as [anchor or "", whole link]. */
function linksInto(page, file) {
  return [...page.matchAll(/\]\(([^)#\s]+)(?:#([^)\s]+))?\)/g)]
    .filter(([, target]) => target === file)
    .map(([whole, , anchor]) => [anchor ?? "", whole]);
}

test("the short upgrade page stays short: 150 lines, three sentences to a paragraph, four columns to a table", () => {
  const lines = read(SHORT_GUIDE).trimEnd().split("\n");
  const prose = lines.filter(
    (line, index) =>
      line !== "" &&
      !/^(#|\||```|\s|- |\d+\. )/.test(line) &&
      !inFence(lines, index),
  );

  assert.deepEqual(
    {
      tooLong: lines.length > 150 ? lines.length : 0,
      longParagraphs: prose.filter(
        (line) => (line.match(/[.!?](\s|$)/g) ?? []).length > 3,
      ),
      wideTables: lines.filter(
        (line) => line.startsWith("|") && line.split("|").length - 2 > 4,
      ),
      dashes: lines.filter((line) => line.includes("\u2014")),
    },
    { tooLong: 0, longParagraphs: [], wideTables: [], dashes: [] },
  );
});

/** Whether a line sits inside a fenced code block. */
function inFence(lines, index) {
  return (
    lines.slice(0, index).filter((line) => line.trimStart().startsWith("```"))
      .length %
      2 ===
    1
  );
}

test("the short upgrade page carries its sections in order, and every link into the reference lands on a heading there", () => {
  const page = read(SHORT_GUIDE);
  const headings = page.split("\n").filter((line) => line.startsWith("## "));
  const anchors = new Set(
    read(UPGRADE_GUIDE)
      .split("\n")
      .filter((line) => /^#{2,3} /.test(line))
      .map(anchorOf),
  );
  const links = linksInto(page, "upgrade-1.3.0-to-2.1.0.md");

  assert.deepEqual(
    {
      headings,
      some: links.length > 5,
      dead: links
        .filter(([anchor]) => anchor !== "" && !anchors.has(anchor))
        .map(([, whole]) => whole),
    },
    {
      headings: [
        "## Before you start",
        "## Create the five additions",
        "## With Argo CD",
        "## With Helm",
        "## If the upgrade stops",
        "## After the upgrade",
        "## Roll back",
      ],
      some: true,
      dead: [],
    },
  );
});

test("the short upgrade page creates the five additions the reference lists, and every version it names is 2.2.0", () => {
  const page = read(SHORT_GUIDE);
  const block = sectionOf(page, "## Create the five additions");
  const additions = tableAfter(
    sectionOf(read(UPGRADE_GUIDE), "## Requirements before you upgrade"),
    "The five additions of requirement 2",
  ).map(([, secret, namespace, key]) => ({
    secret: secret.split(",")[0].replaceAll("`", ""),
    namespace: namespace.replaceAll("`", ""),
    key: key.split(",")[0].replaceAll("`", ""),
  }));
  const versions = [
    ...page.matchAll(/(?:--version |targetRevision: )(\S+)/g),
  ].map(([, version]) => version);

  assert.deepEqual(
    {
      five: additions.length,
      missing: additions
        .filter(
          ({ secret, namespace, key }) =>
            !new RegExp(
              `kubectl -n ${namespace} (create secret generic|patch secret) ${secret} [^\\n]*(\\\\\\n[^\\n]*)?${key}`,
            ).test(block),
        )
        .map(({ secret, key }) => `${secret}/${key}`),
      someVersions: versions.length >= 3,
      otherVersions: versions.filter((version) => version !== "2.2.0"),
    },
    { five: 5, missing: [], someVersions: true, otherVersions: [] },
  );
});

test("the short upgrade page quotes the refusals of the check as the code words them", () => {
  const page = read(SHORT_GUIDE);
  const code = read("apps/lore-api/src/work/auth/upgrade-check-secrets.ts");
  const quoted = [
    "is missing",
    "has no key",
    "must hold the same value",
    "Nothing was changed. The Secrets and their keys are listed in deploy/install/README.md: create what is missing, then upgrade again",
  ];

  assert.deepEqual(
    quoted.filter((text) => !page.includes(text) || !code.includes(text)),
    [],
  );
});

test("the short upgrade page comes first: in the index, in the site's order, and in the install README", () => {
  const index = read("docs/install/upgrades.md");
  const rows = index.split("\n").filter((line) => /^\| \d/.test(line));
  const order = (out) => PAGES.find((page) => page.out === out)?.order;
  const short = PAGES.find(
    (page) => page.out === "upgrade/from-1-3-0-to-2-2-0.md",
  );
  const reference = PAGES.find(
    (page) => page.out === "upgrade/from-1-3-0-to-2-1-0.md",
  );

  assert.deepEqual(
    {
      firstRow: rows[0]?.includes("](upgrade-1.3.0-to-2.2.0.md)"),
      shortBeforeReference:
        order("upgrade/from-1-3-0-to-2-2-0.md") <
        order("upgrade/from-1-3-0-to-2-1-0.md"),
      labels: [short?.label, reference?.label],
      readme: read("docs/install/README.md").includes(
        "(upgrade-1.3.0-to-2.2.0.md",
      ),
      referenceSaysSo: read(UPGRADE_GUIDE)
        .split("\n")
        .slice(0, 6)
        .join("\n")
        .includes("(upgrade-1.3.0-to-2.2.0.md)"),
    },
    {
      firstRow: true,
      shortBeforeReference: true,
      labels: ["From 1.3.0 to 2.2.0", "Upgrade reference: every detail"],
      readme: true,
      referenceSaysSo: true,
    },
  );
});

test("the 1.3.0 to 2.1.0 guide names every setting the upgrade check requires, and quotes messages as the code and charts word them", () => {
  const guide = read(UPGRADE_GUIDE);
  const check = read("apps/lore-api/src/work/auth/upgrade-check.ts");
  const required = [
    ...check
      .slice(check.indexOf("const REQUIRED"))
      .split("]")[0]
      .matchAll(/"([A-Z_]+)"/g),
  ].map(([, name]) => name);
  const quoted = {
    "upgrade stopped to protect lore-floor":
      "deploy/databases/templates/namespaces.yaml",
    "LORE_CI_IDENTITY_TOKENS must be set to true or false when GITHUB_HOST is set":
      "apps/lore-api/src/work/ci-auth-mode.ts",
    "App has no webhook URL configured":
      "apps/lore-api/src/app/app-startup-checks.ts",
    "lookup failed with": "apps/lore-api/src/work/auth/upgrade-check.ts",
    "is not set": "apps/lore-api/src/work/auth/upgrade-check.ts",
  };

  assert.deepEqual(
    {
      some: required.length > 5,
      notNamed: required.filter((name) => !guide.includes(`\`${name}\``)),
      notInSource: Object.entries(quoted)
        .filter(
          ([text, file]) =>
            !(guide.includes(text) && read(file).includes(text)),
        )
        .map(([text]) => text),
    },
    { some: true, notNamed: [], notInSource: [] },
  );
});

test("the 1.3.0 to 2.1.0 guide names only Secrets the install chart writes, and the keys the charts read", () => {
  const guide = read(UPGRADE_GUIDE);
  const written = read("deploy/install/templates/secrets.yaml");
  const secrets = [
    "lore-station-token",
    "lore-api-station-token",
    "lore-gateway-token",
    "github-app-credentials",
    "floor-api",
    "lore-ingest-token",
    "lore-user-token-key",
    "lore-github-oauth",
  ];
  const keys = {
    "webhook-secret": "deploy/chart/charts/lore-api-helm/values.yaml",
    "client-id": "deploy/chart/charts/lore-api-helm/values.yaml",
    "client-secret": "deploy/chart/charts/lore-api-helm/values.yaml",
    gatewaySigningKey: "deploy/install/values.yaml",
  };

  assert.deepEqual(
    {
      secrets: secrets.filter(
        (name) =>
          !(
            guide.includes(`\`${name}\``) &&
            written.includes(`"name" "${name}"`)
          ),
      ),
      keys: Object.entries(keys)
        .filter(
          ([key, file]) =>
            !(guide.includes(`\`${key}\``) && read(file).includes(key)),
        )
        .map(([key]) => key),
    },
    { secrets: [], keys: [] },
  );
});

/** The lines of a template from the env entry of a name up to the next env entry. */
function envEntry(path, name) {
  const lines = read(path).split("\n");
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  const end = lines.findIndex(
    (line, i) =>
      i > start && (line.includes("- name: ") || line.includes("{{- end }}")),
  );

  return start < 0 ? "" : lines.slice(start, end).join("\n");
}

test("the 1.3.0 to 2.1.0 guide says what the charts do: Secrets are written before the check, and which missing token keeps a pod from starting", () => {
  const guide = read(UPGRADE_GUIDE);
  const secretsWeight = Number(
    /hook-weight: "(-?\d+)"/.exec(
      read("deploy/install/templates/_helpers.tpl"),
    )[1],
  );
  const checkWeight = Number(
    lastHookWeight(`${LORE_API_TEMPLATES}/upgrade-check-job.yaml`),
  );
  const entries = {
    apiStation: envEntry(
      `${LORE_API_TEMPLATES}/deployment.yaml`,
      "LORE_STATION_TOKEN",
    ),
    apiGateway: envEntry(
      `${LORE_API_TEMPLATES}/deployment.yaml`,
      "LORE_GATEWAY_TOKEN",
    ),
    mcpGateway: envEntry(
      "deploy/chart/charts/lore-mcp-helm/templates/deployment.yaml",
      "LORE_GATEWAY_TOKEN",
    ),
    stations: envEntry(
      "deploy/chart/charts/stations-helm/templates/_env.tpl",
      "LORE_STATION_TOKEN",
    ),
  };

  assert.deepEqual(
    {
      secretsFirst: secretsWeight < checkWeight,
      saysSo: guide.includes("It writes its Secrets first, before the check."),
      optional: Object.fromEntries(
        Object.entries(entries).map(([name, entry]) => [
          name,
          entry === "" ? "missing" : entry.includes("optional: true"),
        ]),
      ),
      saysStationsOptional: guide.includes("which reads it as optional"),
    },
    {
      secretsFirst: true,
      saysSo: true,
      optional: {
        apiStation: false,
        apiGateway: false,
        mcpGateway: false,
        stations: true,
      },
      saysStationsOptional: true,
    },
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

test("the requirements of the 1.3.0 to 2.1.0 guide come before any procedure, and every row links to a section of the page", () => {
  const guide = read(UPGRADE_GUIDE);
  const headings = guide.split("\n").filter((line) => /^#{2,3} /.test(line));
  const anchors = headings.map(anchorOf);
  const rows = tableAfter(guide, "## Requirements before you upgrade");
  const links = rows.map((cells) =>
    [...cells.at(-1).matchAll(/\]\(#([^)]+)\)/g)].map(([, anchor]) => anchor),
  );

  assert.deepEqual(
    {
      first: headings[0],
      rows: rows.length >= 15,
      numbered: rows.map(([number]) => Number(number)),
      fourParts: rows.filter(
        (cells) => cells.length !== 5 || cells.some((cell) => cell === ""),
      ),
      withoutLink: rows
        .filter((_, i) => links[i].length === 0)
        .map(([number]) => number),
      deadLinks: links.flat().filter((anchor) => !anchors.includes(anchor)),
      deadAnywhere: [...guide.matchAll(/\]\(#([^)]+)\)/g)]
        .map(([, anchor]) => anchor)
        .filter((anchor) => !anchors.includes(anchor)),
      repeatedAnchors: anchors.filter(
        (anchor, i) => anchors.indexOf(anchor) !== i,
      ),
    },
    {
      first: "## Requirements before you upgrade",
      rows: true,
      numbered: rows.map((_, i) => i + 1),
      fourParts: [],
      withoutLink: [],
      deadLinks: [],
      deadAnywhere: [],
      repeatedAnchors: [],
    },
  );
});

test("the requirements name the five additions as the install chart writes them, and the settings the upgrade check and the start require", () => {
  const guide = read(UPGRADE_GUIDE);
  const section = sectionOf(guide, "## Requirements before you upgrade");
  const written = read("deploy/install/templates/secrets.yaml");
  const additions = tableAfter(
    section,
    "The five additions of requirement 2",
  ).map(([, secret, namespace, key]) => ({
    secret: secret.split(",")[0],
    namespace,
    key: key.split(",")[0],
  }));
  const check = read("apps/lore-api/src/work/auth/upgrade-check.ts");
  const start = read("apps/lore-api/src/app/boot-env.ts");
  const checked = {
    "client-id": "GITHUB_APP_CLIENT_ID",
    "client-secret": "GITHUB_APP_CLIENT_SECRET",
    "app-id": "GITHUB_APP_ID",
    "private-key": "GITHUB_APP_PRIVATE_KEY",
    "installation-id": "GITHUB_APP_INSTALLATION_ID",
  };
  const named = ["GITHUB_OAUTH_CLIENT_ID", "GITHUB_OAUTH_CLIENT_SECRET"];
  const apiValues = read("deploy/chart/charts/lore-api-helm/values.yaml");

  assert.deepEqual(
    {
      additions: additions.map(({ secret }) => secret),
      notWritten: additions
        .filter(
          ({ secret, namespace, key }) =>
            !(
              (written.includes(
                `"namespace" "${namespace}" "name" "${secret}"`,
              ) ||
                (namespace === "lore-floor" &&
                  written.includes(
                    `"namespace" $release "name" "${secret}"`,
                  ))) &&
              written.includes(`"${key}"`)
            ),
        )
        .map(({ secret }) => secret),
      keysNotInBlock: Object.keys(checked).filter(
        (key) => !section.includes(`github-app-credentials ${key} 1`),
      ),
      keysNotRead: Object.entries(checked)
        .filter(
          ([key, setting]) =>
            !(apiValues.includes(key) && check.includes(`"${setting}"`)),
        )
        .map(([key]) => key),
      // 2.1.0 required the two; the release after it does not (the check and the start no longer list them), so only the page is held to naming them.
      oauth: named.filter(
        (setting) =>
          !section.includes(setting) ||
          check.includes(`"${setting}"`) ||
          start.includes(`"${setting}"`),
      ),
      ciSetting:
        section.includes("`LORE_CI_IDENTITY_TOKENS`") &&
        read("apps/lore-api/src/work/ci-auth-mode.ts").includes(
          "LORE_CI_IDENTITY_TOKENS",
        ),
    },
    {
      additions: [
        "lore-station-token",
        "lore-api-station-token",
        "lore-gateway-token",
        "github-app-credentials",
        "floor-api",
      ],
      notWritten: [],
      keysNotInBlock: [],
      keysNotRead: [],
      oauth: [],
      ciSetting: true,
    },
  );
});

test("the 1.3.0 to 2.1.0 guide names what the rollback of the install guide requires, before the older release is installed", () => {
  const rollback = sectionOf(read(UPGRADE_GUIDE), "## Roll back");
  const order = [
    "LORE_UTOPIA_PUSH_KEYS_PLAIN",
    "rollbackCleanup.enabled=true",
    "**Install 1.3.0**",
    "ingest-secret-repair",
  ].map((text) => rollback.indexOf(text));

  assert.deepEqual(
    {
      inOrder: order.every(
        (at, i) => at >= 0 && (i === 0 || at > order[i - 1]),
      ),
      logLine: read("apps/lore-api/src/app/utopia-at-boot.ts").includes(
        "stored push keys back to plain text",
      ),
      quoted: rollback.includes("stored push keys back to plain text"),
      agentsFirst:
        rollback.indexOf("Let running agents finish first") >= 0 &&
        rollback.indexOf("Let running agents finish first") < order[0],
    },
    { inOrder: true, logLine: true, quoted: true, agentsFirst: true },
  );
});

test("the 1.3.0 to 2.1.0 guide states the refusals 2.1.0 adds at start and at render as the code and chart word them", () => {
  const guide = read(UPGRADE_GUIDE);
  const requirements = sectionOf(guide, "## Requirements before you upgrade");
  const quoted = {
    "LORE_USER_TOKEN_ENCRYPTION_KEY must decode to 32 bytes":
      "apps/lore-api/src/app/boot-env.ts",
    "env.LORE_FACT_MODEL is required when env.LORE_LLM_PROVIDER is openai":
      "deploy/chart/charts/lore-api-helm/templates/_lore.tpl",
    "LORE_CI_IDENTITY_TOKENS must be set to true or false when GITHUB_HOST is set":
      "apps/lore-api/src/work/ci-auth-mode.ts",
  };
  const gateway = read("apps/mcp-server/src/transport/http-transport.ts");

  assert.deepEqual(
    {
      notInSource: Object.entries(quoted)
        .filter(
          ([text, file]) =>
            !(guide.includes(text) && read(file).includes(text)),
        )
        .map(([text]) => text),
      required: [
        "`lore-user-token-key`",
        "`LORE_FACT_MODEL`",
        "No agent run is in progress",
      ].filter((text) => !requirements.includes(text)),
      gatewayRefusesTheFixedToken: gateway.includes(
        'const authToken = agentMode ? ""',
      ),
      keyFormChecked:
        requirements.includes("'^[0-9a-fA-F]{64}$'") &&
        requirements.includes("'^[A-Za-z0-9+/_-]{43}=?$'") &&
        !requirements.includes("sign_in_key | tr -d"),
    },
    {
      notInSource: [],
      required: [],
      gatewayRefusesTheFixedToken: true,
      keyFormChecked: true,
    },
  );
});

test("the 1.3.0 to 2.1.0 guide gives the rollback under Argo CD the same four steps, with the 1.3.0 values put back", () => {
  const rollback = sectionOf(read(UPGRADE_GUIDE), "## Roll back");
  const argo = rollback.slice(rollback.indexOf("Under Argo CD"));
  const order = [
    "LORE_UTOPIA_PUSH_KEYS_PLAIN",
    "rollbackCleanup.enabled: true",
    "`targetRevision` back to `1.3.0`",
    "lore-platform.lore-api.env.GITHUB_ORG",
    "Run the sweep",
  ].map((text) => argo.indexOf(text));

  assert.deepEqual(
    order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])),
    true,
  );
});

test("the upgrade reference page points to the 1.3.0 guide, and the guide page carries its intro and sidebar labels", () => {
  const helm = PAGES.find((page) => page.out === "upgrade/helm.md");
  const guide = PAGES.find(
    (page) => page.out === "upgrade/from-1-3-0-to-2-1-0.md",
  );

  assert.deepEqual(
    [
      helm.intro.includes("/upgrade/from-1-3-0-to-2-1-0/"),
      helm.label,
      guide.label,
      guide.intro.includes("/argo-cd/published-chart/"),
      guide.intro.includes("/organizations/overview/"),
      read("website/astro.config.mjs").includes('label: "Upgrades"'),
    ],
    [
      true,
      "Reference: upgrade and rollback",
      "Upgrade reference: every detail",
      true,
      true,
      true,
    ],
  );
});

test("the install README links to the upgrades index and to the 1.3.0 to 2.1.0 guide", () => {
  const readme = read("docs/install/README.md");

  assert.deepEqual(
    {
      index: readme.includes("(upgrades.md"),
      guide: readme.includes("(upgrade-1.3.0-to-2.1.0.md"),
    },
    { index: true, guide: true },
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
