import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const CHARTS = "deploy/chart/charts";
const ORG_SETTINGS = ["GITHUB_ORG", "GITHUB_ORGS"] as const;
const INSTALL_EXAMPLES = ["aks", "gke", "local", "minimal"].map(
  (cluster) => `deploy/install/values.${cluster}.example.yaml`,
);

interface ChartEnv {
  env?: Record<string, unknown>;
}

interface InstallValues {
  global?: { github?: { org?: unknown; orgs?: unknown } };
  "lore-api"?: ChartEnv;
  "lore-stations"?: ChartEnv;
  "lore-platform"?: { "lore-api"?: ChartEnv; "lore-stations"?: ChartEnv };
}

describe("The install's GitHub organizations are set in one place, global.github (FR-599 to FR-604)", () => {
  it("renders the plain env of lore-api's Deployment, its upgrade-check and upgrade-cleanup Jobs and the stations through lore.plainEnv, and of no other subchart", () => {
    expect(templatesIncludingPlainEnv()).toEqual([
      'lore-api-helm/templates/deployment.yaml: include "lore.plainEnv" (list "lore-api" .)',
      'lore-api-helm/templates/upgrade-check-job.yaml: include "lore.plainEnv" (list "lore-api" .)',
      'lore-api-helm/templates/upgrade-cleanup-job.yaml: include "lore.plainEnv" (list "lore-api" .)',
      'stations-helm/templates/_env.tpl: include "lore.plainEnv" (list "lore-stations" .)',
    ]);
  });

  it("adds GITHUB_ORG from global.github.org and GITHUB_ORGS from a non-empty global.github.orgs, comma-joined and as written, in place of the chart's own env entry of that name", () => {
    const plainEnv = plainEnvTemplate();

    expect({
      readsTheSharedBlock: plainEnv.includes(
        "{{- $github := ($root.Values.global | default dict).github | default dict -}}",
      ),
      setsTheMainOrganization:
        /\{\{- with \(\$github\.org \| default "" \| toString \| trim\) -\}\}\s*\{\{- \$_ := set \$shared "GITHUB_ORG" \. -\}\}/.test(
          plainEnv,
        ),
      setsTheListOnlyWhenItNamesOne:
        /\{\{- if \$logins -\}\}\s*\{\{- \$_ := set \$shared "GITHUB_ORGS" \(join "," \(uniq \$logins\)\) -\}\}/.test(
          plainEnv,
        ),
      rendersTheGlobalValueOverOwnEnv:
        plainEnv.includes("{{- $own := $root.Values.env | default dict -}}") &&
        plainEnv.includes(
          '{{- $env = merge (dict) $shared (omit $own "GITHUB_ORG" "GITHUB_ORGS") -}}',
        ),
      rendersTheMergedEnv: plainEnv.includes("{{- range $key, $val := $env }}"),
    }).toEqual({
      readsTheSharedBlock: true,
      setsTheMainOrganization: true,
      setsTheListOnlyWhenItNamesOne: true,
      rendersTheGlobalValueOverOwnEnv: true,
      rendersTheMergedEnv: true,
    });
  });

  it("stops the render, naming GITHUB_ORGS and GITHUB_ORG with their values paths, when the list does not contain the main organization in any letter case", () => {
    const plainEnv = plainEnvTemplate();

    expect({
      lowersTheMainOrganization: plainEnv.includes(
        '{{- $org := index $env "GITHUB_ORG" | default "" | toString | trim | lower -}}',
      ),
      lowersEachListedLogin: plainEnv.includes("{{- with (trim . | lower) -}}"),
      failsWhenTheListLacksIt:
        /\{\{- if and \$served \(not \(has \$org \$served\)\) -\}\}\s*\{\{- fail \(printf "%s: GITHUB_ORGS \(global\.github\.orgs\) must contain GITHUB_ORG \(global\.github\.org\), the main organization: /.test(
          plainEnv,
        ),
    }).toEqual({
      lowersTheMainOrganization: true,
      lowersEachListedLogin: true,
      failsWhenTheListLacksIt: true,
    });
  });

  it("stops the render, naming both settings and both values, when the chart's own env.GITHUB_ORG or env.GITHUB_ORGS and global.github name different organizations, comparing logins trimmed and without letter case and lists as sets", () => {
    const plainEnv = plainEnvTemplate();

    expect({
      trimsTheOwnOrganization: plainEnv.includes(
        '{{- $ownOrg := index $own "GITHUB_ORG" | default "" | toString | trim -}}',
      ),
      failsOnADifferentOrganization:
        /\{\{- if and \$ownOrg \$sharedOrg \(ne \(lower \$ownOrg\) \(lower \$sharedOrg\)\) -\}\}\s*\{\{- fail \(printf "%s: env\.GITHUB_ORG is %q and global\.github\.org is %q: the two must agree; set the organization in global\.github\.org only" \$service \$ownOrg \$sharedOrg\) -\}\}/.test(
          plainEnv,
        ),
      failsOnADifferentSet:
        /\{\{- if and \$ownSet \(ne \(join "," \(sortAlpha \(uniq \$ownSet\)\)\) \(join "," \(sortAlpha \(uniq \$sharedSet\)\)\)\) -\}\}\s*\{\{- fail \(printf "%s: env\.GITHUB_ORGS is %q and global\.github\.orgs is %q: the two must agree; set the list in global\.github\.orgs only" /.test(
          plainEnv,
        ),
      comparesBeforeMerging:
        plainEnv.indexOf("the two must agree; set the list") <
        plainEnv.indexOf("{{- $env = merge (dict) $shared (omit $own"),
    }).toEqual({
      trimsTheOwnOrganization: true,
      failsOnADifferentOrganization: true,
      failsOnADifferentSet: true,
      comparesBeforeMerging: true,
    });
  });

  it("lets global.github alone decide both variables once it sets either: a chart's own env.GITHUB_ORGS with no global.github.orgs stops the render naming the chart, the key and its value, the chart's own entries are never rendered then, and with global.github unset the chart's own env renders untouched", () => {
    const plainEnv = plainEnvTemplate();

    expect({
      startsFromTheOwnEnv: plainEnv.includes("{{- $env := $own -}}"),
      switchesOnAnyGlobalValue: plainEnv.includes("{{- if $shared -}}"),
      refusesAListLeftBehind:
        /\{\{- if and \$ownSet \(not \$sharedSet\) -\}\}\s*\{\{- fail \(printf "%s: env\.GITHUB_ORGS is %q but global\.github\.orgs is not set: the organizations are set in global\.github only; move the list to global\.github\.orgs" \$service \$ownOrgs\) -\}\}/.test(
          plainEnv,
        ),
      dropsTheOwnEntries: plainEnv.includes(
        '{{- $env = merge (dict) $shared (omit $own "GITHUB_ORG" "GITHUB_ORGS") -}}',
      ),
      checksTheMainOrganizationAfterwards:
        plainEnv.indexOf("{{- $env = merge (dict) $shared (omit $own") <
        plainEnv.indexOf('{{- $org := index $env "GITHUB_ORG"'),
    }).toEqual({
      startsFromTheOwnEnv: true,
      switchesOnAnyGlobalValue: true,
      refusesAListLeftBehind: true,
      dropsTheOwnEntries: true,
      checksTheMainOrganizationAfterwards: true,
    });
  });

  it("keeps one copy of the helper in every subchart, so lore-api and the stations apply the same rule", () => {
    const copies = readdirSync(path.join(REPO_ROOT, CHARTS)).map((chart) =>
      read(`${CHARTS}/${chart}/templates/_lore.tpl`),
    );

    expect({
      copies: copies.length,
      distinct: new Set(copies).size,
      definesPlainEnv: copies.every((copy) =>
        copy.includes('{{- define "lore.plainEnv" -}}'),
      ),
    }).toEqual({ copies: 5, distinct: 1, definesPlainEnv: true });
  });

  it("names re-cinq once under global.github.org on the internal cluster, with no list and no GITHUB_ORG or GITHUB_ORGS entry in lore-api's or the stations' env", () => {
    const internal = parse(
      read("deploy/clusters/internal-cluster.values.yaml"),
    ) as InstallValues;

    expect({
      github: internal.global?.github,
      loreApiEnv: orgSettingsIn(internal["lore-api"]),
      stationsEnv: orgSettingsIn(internal["lore-stations"]),
    }).toEqual({ github: { org: "re-cinq" }, loreApiEnv: [], stationsEnv: [] });
  });

  it("shows global.github.org as a required placeholder and global.github.orgs as a commented option in every install example, with no GITHUB_ORG or GITHUB_ORGS env entry", () => {
    const examples = INSTALL_EXAMPLES.map((file) => {
      const text = read(file);
      const values = parse(text) as InstallValues;

      return {
        file,
        github: values.global?.github,
        listShownCommented: /^ {4}# orgs: \[org-one, org-two\]$/m.test(text),
        envEntries: [
          ...orgSettingsIn(values["lore-platform"]?.["lore-api"]),
          ...orgSettingsIn(values["lore-platform"]?.["lore-stations"]),
        ],
      };
    });

    expect(examples).toEqual(
      INSTALL_EXAMPLES.map((file) => ({
        file,
        github: { org: "CHANGE-ME" },
        listShownCommented: true,
        envEntries: [],
      })),
    );
  });

  it("defaults the install chart to no organization and an empty list, so nothing is rendered until the installer names one", () => {
    const install = parse(read("deploy/install/values.yaml")) as InstallValues;

    expect({
      github: install.global?.github,
      envEntries: [
        ...orgSettingsIn(install["lore-platform"]?.["lore-api"]),
        ...orgSettingsIn(install["lore-platform"]?.["lore-stations"]),
      ],
    }).toEqual({ github: { org: "", orgs: [] }, envEntries: [] });
  });

  it("tells an existing install in docs/github-setup.md to move GITHUB_ORG and GITHUB_ORGS from lore-platform.lore-api.env to global.github, because the stations never see that env, the two places must agree and global.github is the only place once used", () => {
    const setup = read("docs/github-setup.md");

    expect({
      namesTheMainOrganizationSetting: setup.includes(
        "| Organization name | `global.github.org`",
      ),
      namesTheListSetting: setup.includes(
        "| Several organizations (optional) | `global.github.orgs`",
      ),
      saysTheOldPlaceStillWorksForLoreApiOnly: setup.includes(
        "That still works for lore-api while `global.github` sets neither value, but the stations never see it.",
      ),
      saysTheTwoPlacesMustAgree: setup.includes(
        "the two must agree; the chart refuses to render when they differ",
      ),
      saysGlobalIsTheOnlyPlaceOnceUsed: setup.includes(
        "Once `global.github` is used, the organizations are set there only",
      ),
      saysWhatToDo: setup.includes(
        "Move both to `global.github` and delete the `env` entries.",
      ),
      installGuidesNameTheSetting: ["aks", "gke", "local"].every((guide) =>
        read(`docs/install/${guide}.md`).includes("`global.github.org`"),
      ),
    }).toEqual({
      namesTheMainOrganizationSetting: true,
      namesTheListSetting: true,
      saysTheOldPlaceStillWorksForLoreApiOnly: true,
      saysTheTwoPlacesMustAgree: true,
      saysGlobalIsTheOnlyPlaceOnceUsed: true,
      saysWhatToDo: true,
      installGuidesNameTheSetting: true,
    });
  });
});

function templatesIncludingPlainEnv(): string[] {
  return readdirSync(path.join(REPO_ROOT, CHARTS))
    .flatMap((chart) =>
      readdirSync(path.join(REPO_ROOT, CHARTS, chart, "templates"))
        .filter((file) => file !== "_lore.tpl")
        .map((file) => `${chart}/templates/${file}`),
    )
    .flatMap((template) =>
      [
        ...read(`${CHARTS}/${template}`).matchAll(
          /include "lore\.plainEnv" \(list "[a-z-]+" \.\)/g,
        ),
      ].map((match) => `${template}: ${match[0]}`),
    )
    .sort();
}

function plainEnvTemplate(): string {
  const sharedTemplates = read(`${CHARTS}/lore-api-helm/templates/_lore.tpl`);
  const start = sharedTemplates.indexOf('{{- define "lore.plainEnv" -}}');

  return start < 0 ? "" : sharedTemplates.slice(start);
}

function orgSettingsIn(chart: ChartEnv | undefined): string[] {
  return ORG_SETTINGS.filter((setting) => setting in (chart?.env ?? {}));
}

function read(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}
