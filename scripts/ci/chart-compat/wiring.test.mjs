// Where the compatibility check runs, and with what: a check that publication
// does not wait for, or that runs under whatever Helm is newest that day,
// protects nothing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { parse } from "yaml";

const read = (path) =>
  parse(readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8"));
const here = (path) => new URL(`./${path}`, import.meta.url);

const release = read(".github/workflows/release.yml");
const pullRequest = read(".github/workflows/helm-render.yml");
const fixtures = parse(readFileSync(here("fixtures.yaml"), "utf8"));
const CHECK = "node scripts/ci/chart-compat/check.mjs";

const needs = (job) => [release.jobs[job].needs].flat();
const helmVersions = (job) =>
  job.steps
    .filter((step) => String(step.uses ?? "").startsWith("azure/setup-helm@"))
    .map((step) => step.with?.version);

describe("the release", () => {
  const compatibility = release.jobs.compatibility;
  const runs = (job) => job.steps.map((step) => String(step.run ?? ""));

  it("checks the charts in a job that can only read", () => {
    assert.deepEqual(compatibility.permissions, { contents: "read" });

    for (const run of runs(compatibility)) {
      assert.doesNotMatch(
        run,
        /helm push|helm registry login|imagetools create|release-images\.sh/,
      );
    }
  });

  it("checks the archives after the step that builds them, under both Helms", () => {
    const steps = runs(compatibility);
    const packaged = steps.findIndex((run) =>
      run.includes("package-install-chart.sh"),
    );
    const checks = steps.flatMap((run, index) =>
      run.includes(`${CHECK} --candidate dist`) ? [index] : [],
    );

    assert.equal(checks.length, 2);
    assert.ok(packaged !== -1 && packaged < checks[0]);

    const versions = helmVersions(compatibility);

    assert.match(versions[0], /^v4\.\d+\.\d+$/);
    assert.match(versions[1], /^v3\.\d+\.\d+$/);
    assert.deepEqual(
      versions,
      helmVersions(pullRequest.jobs["install-chart-package"]),
    );
  });

  it("publishes no image, chart or pack tag before the check passed", () => {
    for (const job of ["images", "pack-tag", "chart"]) {
      assert.ok(needs(job).includes("compatibility"), job);
    }
    assert.ok(needs("chart").includes("images"));
    assert.ok(
      needs("release").includes("images") && needs("release").includes("chart"),
    );
  });

  it("checks the archives it pushes, after packaging them and before the push", () => {
    const steps = runs(release.jobs.chart);
    const packaged = steps.findIndex((run) =>
      run.includes("package-install-chart.sh"),
    );
    const checked = steps.findIndex((run) =>
      run.includes(`${CHECK} --candidate dist`),
    );
    const pushed = steps.findIndex((run) => run.includes("helm push"));

    assert.ok(packaged !== -1 && packaged < checked);
    assert.ok(checked < pushed);
  });

  it("logs in to the registry only after every step that runs Node packages, and caches none of them", () => {
    const chart = release.jobs.chart;
    const steps = runs(chart);
    const login = steps.findIndex((run) => run.includes("helm registry login"));
    const lastNode = steps.findLastIndex((run) => /\b(npm|node)\b/.test(run));
    const node = chart.steps.find((step) =>
      String(step.uses ?? "").startsWith("actions/setup-node@"),
    );

    assert.ok(lastNode !== -1 && lastNode < login);
    assert.equal(node.with.cache, undefined);
  });
});

describe("a pull request", () => {
  const job = pullRequest.jobs["install-chart-package"];

  it("runs the check under an exact Helm 4 and under the oldest Helm 3 the guide supports", () => {
    const versions = helmVersions(job);

    assert.equal(versions.length, 2);
    assert.match(versions[0], /^v4\.\d+\.\d+$/);
    assert.match(versions[1], /^v3\.\d+\.\d+$/);
    assert.equal(
      job.steps.filter(
        (step) =>
          String(step.run ?? "").includes(CHECK) &&
          !String(step.run).includes("--show"),
      ).length,
      2,
    );
  });

  it("names that oldest Helm in every install guide", () => {
    const oldest = helmVersions(job)[1].replace(/^v(\d+\.\d+)\..*$/, "$1");

    for (const guide of ["aks", "gke", "local"]) {
      const text = readFileSync(
        new URL(`../../../docs/install/${guide}.md`, import.meta.url),
        "utf8",
      );

      assert.ok(text.includes(`Helm ${oldest} or newer`), guide);
    }
  });

  it("runs when the charts, the check or its Node packages change", () => {
    const paths = pullRequest.on.pull_request.paths;

    for (const path of [
      "deploy/**",
      "scripts/ci/chart-compat/**",
      "scripts/ci/fill-example-placeholders.sh",
      "scripts/ci/package-install-chart.sh",
      "package.json",
      "package-lock.json",
    ]) {
      assert.ok(paths.includes(path), path);
    }
  });
});

describe("--show and the upgrade render", () => {
  const steps = pullRequest.jobs["install-chart-package"].steps;
  const source = readFileSync(here("check.mjs"), "utf8");

  it("is exercised on every pull request: an added object comes out as the ledger holds it, and an object no fixture adds fails with nothing on stdout", () => {
    const shown = steps.map((step) => String(step.run ?? "")).join("\n");
    const expected = [
      '--show "monitoring.coreos.com/v1 PrometheusRule lore-ui/lore-factory-constant-price"',
      "| diff - scripts/ci/chart-compat/accepted/lore-factory-constant-price.yaml",
      '--show "v1 Secret none/none" > "$RUNNER_TEMP/show.out"; then',
      'test ! -s "$RUNNER_TEMP/show.out"',
    ];

    assert.deepEqual(
      expected.filter((line) => !shown.includes(line)),
      [],
    );
  });

  it("renders every fixture once as an install and once with --is-upgrade", () => {
    assert.match(source, /for \(const upgrade of \[false, true\]\)/);
    assert.match(source, /\.\.\.\(upgrade \? \["--is-upgrade"\] : \[\]\)/);
  });

  it("pushes the release's archive only after comparing it under the same exact Helm as the check before it", () => {
    assert.deepEqual(helmVersions(release.jobs.chart), [
      helmVersions(release.jobs.compatibility)[0],
    ]);
  });
});

describe("the fixtures", () => {
  const names = fixtures.map((fixture) => fixture.name);

  it("cover every shape an install of the baseline can have", () => {
    for (const name of [
      "install-aks",
      "install-gke",
      "install-local",
      "install-minimal",
      "install-secrets-from-outside",
      "install-utopia-off",
      "install-monitoring-and-network-policies",
      "install-custom-service-namespaces",
      "platform-defaults",
      "platform-ci-shape",
      "platform-ingress-variants",
      "platform-plain-http",
      "platform-database",
      "platform-database-restore",
      "databases-defaults",
      "databases-custom-namespaces",
      "databases-backups",
      "databases-backup-lore-only",
      "databases-backup-floor-only",
      "databases-two-instances",
    ]) {
      assert.ok(names.includes(name), name);
    }
    assert.equal(new Set(names).size, names.length);
  });

  it("name a chart the check knows and values files that exist", () => {
    for (const fixture of fixtures) {
      assert.ok(
        ["lore-install", "lore-platform", "lore-databases"].includes(
          fixture.chart,
        ),
        fixture.name,
      );

      for (const values of fixture.values) {
        assert.ok(
          values.startsWith("example:") || existsSync(here(values)),
          `${fixture.name}: ${values}`,
        );
      }
    }
  });
});

describe("the baseline", () => {
  const baseline = JSON.parse(readFileSync(here("baseline.json"), "utf8"));

  it("names a version and pins both published archives by sha256", () => {
    assert.match(baseline.version, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(Object.keys(baseline.archives).sort(), [
      "lore-databases",
      "lore-install",
    ]);

    for (const digest of Object.values(baseline.archives)) {
      assert.match(digest, /^[0-9a-f]{64}$/);
    }
  });
});

describe("the check", () => {
  const check = fileURLToPath(here("check.mjs"));

  it("refuses to run without a candidate directory", () => {
    const result = spawnSync("node", [check], { encoding: "utf8" });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /usage: check\.mjs --candidate/);
  });

  it("with --show and no candidate directory, prints the usage error and nothing on stdout", () => {
    const result = spawnSync(
      "node",
      [check, "--show", "v1 Secret lore-floor/none"],
      { encoding: "utf8" },
    );

    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /usage: check\.mjs --candidate/);
  });

  it("refuses a baseline archive whose sha256 is not the pinned one", () => {
    const baseline = mkdtempSync(join(tmpdir(), "compat-baseline-"));
    const candidate = mkdtempSync(join(tmpdir(), "compat-candidate-"));
    const bin = mkdtempSync(join(tmpdir(), "compat-helm-"));
    const pinned = JSON.parse(readFileSync(here("baseline.json"), "utf8"));

    try {
      writeFileSync(join(bin, "helm"), "#!/bin/sh\necho v0.0.0\n", {
        mode: 0o755,
      });

      for (const chart of Object.keys(pinned.archives)) {
        writeFileSync(
          join(baseline, `${chart}-${pinned.version}.tgz`),
          "not the pinned archive",
        );
      }
      const result = spawnSync(
        "node",
        [check, "--candidate", candidate, "--baseline", baseline],
        {
          encoding: "utf8",
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        },
      );

      assert.equal(result.status, 1);
      assert.match(
        result.stderr + result.stdout,
        /archive is sha256:[0-9a-f]{64}; baseline\.json pins sha256:[0-9a-f]{64}/,
      );
    } finally {
      for (const directory of [baseline, candidate, bin]) {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  });

  it("leaves no scratch directory behind when it stops on a baseline it cannot use", () => {
    const scratch = mkdtempSync(join(tmpdir(), "compat-wiring-"));
    const empty = mkdtempSync(join(tmpdir(), "compat-empty-"));

    try {
      const result = spawnSync(
        "node",
        [check, "--candidate", empty, "--baseline", empty],
        { encoding: "utf8", env: { ...process.env, TMPDIR: scratch } },
      );

      assert.equal(result.status, 1);
      assert.deepEqual(readdirSync(scratch), []);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("package-install-chart.sh", () => {
  it("fills the examples through the shared script and has no substitution of its own", () => {
    const script = readFileSync(
      new URL("../package-install-chart.sh", import.meta.url),
      "utf8",
    );

    assert.equal(script.match(/fill-example-placeholders\.sh/g).length, 3);
    assert.doesNotMatch(script, /\bsed\b[^\n]*CHANGE-ME/);
  });
});
