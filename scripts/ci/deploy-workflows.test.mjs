import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

// Every workflow whose `deploy` job records the freshly built image tag in the
// cluster values through bump-image-tag.sh; Argo CD rolls it out from main.
// main only takes pull requests, so the job pushes a branch and merges a pull
// request for it: it needs to write contents and pull requests.
const UMBRELLA_DEPLOY_WORKFLOWS = [
  ".github/workflows/build-mcp-server.yml",
  ".github/workflows/build-lore-api.yml",
  ".github/workflows/build-stations.yml",
  ".github/workflows/build-ui.yml",
  ".github/workflows/build-agent-image.yml",
];

function deployJob(workflow) {
  const job = parse(readFileSync(workflow, "utf-8")).jobs.deploy;

  assert.ok(job, `${workflow}: has no deploy job`);

  return job;
}

test("every umbrella deploy job records its image tag with bump-image-tag.sh and may merge a pull request for it", () => {
  for (const workflow of UMBRELLA_DEPLOY_WORKFLOWS) {
    const job = deployJob(workflow);
    const runsTagBump = job.steps.some((step) =>
      String(step.run ?? "").includes("scripts/ci/bump-image-tag.sh"),
    );

    assert.equal(
      runsTagBump,
      true,
      `${workflow}: deploy job never calls bump-image-tag.sh`,
    );
    assert.deepEqual(
      {
        contents: job.permissions.contents,
        pullRequests: job.permissions["pull-requests"],
      },
      { contents: "write", pullRequests: "write" },
      `${workflow}: deploy job cannot merge the tag bump`,
    );
  }
});

function stepRuns(job, text) {
  return job.steps.some((step) => String(step.run ?? "").includes(text));
}

const releaseJobs = parse(
  readFileSync(".github/workflows/release.yml", "utf-8"),
).jobs;

test("the release workflow packages and pushes the lore-install chart with the script, with write access to packages", () => {
  const job = releaseJobs.chart;

  assert.deepEqual(
    {
      packages: job.permissions.packages,
      packagesScript: stepRuns(job, "scripts/ci/package-install-chart.sh"),
      pushes: stepRuns(job, "helm push"),
    },
    { packages: "write", packagesScript: true, pushes: true },
  );
});

test("the release workflow pushes the lore-databases chart next to lore-install", () => {
  assert.equal(
    stepRuns(releaseJobs.chart, 'helm push "dist/lore-databases-${TAG#v}.tgz"'),
    true,
  );
});

test("the GitHub release waits for the lore-install chart push", () => {
  assert.deepEqual(releaseJobs.release.needs, ["images", "chart"]);
});

test("pull requests that change the install chart package it with the release script", () => {
  const workflow = parse(
    readFileSync(".github/workflows/helm-render.yml", "utf-8"),
  );
  const job = workflow.jobs["install-chart-package"];

  assert.deepEqual(
    {
      watchesScript: workflow.on.pull_request.paths.includes(
        "scripts/ci/package-install-chart.sh",
      ),
      runsScript: stepRuns(job, "scripts/ci/package-install-chart.sh v0.0.0"),
    },
    { watchesScript: true, runsScript: true },
  );
});

function stepIndex(job, text) {
  return job.steps.findIndex((step) => String(step.run ?? "").includes(text));
}

test("the release workflow checks the pins on the packaged archive after packaging and before pushing, and not in verify", () => {
  const job = releaseJobs.chart;

  assert.deepEqual(
    {
      verifyChecksPins: stepRuns(releaseJobs.verify, "check-install-pins.sh"),
      packagesBeforeCheck:
        stepIndex(job, "package-install-chart.sh") <
        stepIndex(job, "check-install-pins.sh"),
      checksBeforePush:
        stepIndex(job, "check-install-pins.sh") < stepIndex(job, "helm push"),
    },
    {
      verifyChecksPins: false,
      packagesBeforeCheck: true,
      checksBeforePush: true,
    },
  );
});

test("the release job appends to a release that exists, creates one otherwise and keeps --verify-tag", () => {
  const script = releaseJobs.release.steps
    .map((step) => String(step.run ?? ""))
    .join("\n");

  assert.deepEqual(
    {
      looksForRelease: script.includes('gh release view "$TAG"'),
      editsIt: script.includes('gh release edit "$TAG" --notes-file'),
      createsIt: script.includes('gh release create "$TAG"'),
      verifiesTag: script.includes("--verify-tag"),
    },
    {
      looksForRelease: true,
      editsIt: true,
      createsIt: true,
      verifiesTag: true,
    },
  );
});

test("pull requests that change the install chart check the pins of the v0.0.0 archive they package", () => {
  const job = parse(readFileSync(".github/workflows/helm-render.yml", "utf-8"))
    .jobs["install-chart-package"];

  assert.equal(stepRuns(job, "check-install-pins.sh v0.0.0 "), true);
});

// The services that report their build on lore-api's GET /api/versions, by
// the key they report under there.
const LIVE_BUILD_KEYS = {
  ".github/workflows/build-lore-api.yml": "lore-api",
  ".github/workflows/build-stations.yml": "stations",
  ".github/workflows/build-mcp-server.yml": "lore-mcp",
  ".github/workflows/build-ui.yml": "lore-ui",
};

const jobsOf = (workflow) => parse(readFileSync(workflow, "utf-8")).jobs;

test("every service deploy waits in a verify job until the service reports the deployed build, before any smoke test", () => {
  for (const [workflow, key] of Object.entries(LIVE_BUILD_KEYS)) {
    const jobs = jobsOf(workflow);

    assert.deepEqual(
      {
        afterDeploy: jobs.verify?.needs.includes("deploy"),
        fullHistory: jobs.verify?.steps[0].with?.["fetch-depth"],
        verifies: stepRuns(jobs.verify, `verify-live-build.sh ${key} `),
        smokeWaits: jobs.smoke ? jobs.smoke.needs === "verify" : true,
        // without a token that can read the build, the deploy is judged by the
        // smoke test's health check (FR-522), not reported as failed
        warnsWhenUnreadable:
          jobs.verify?.steps.find((step) =>
            step.run?.includes("verify-live-build.sh"),
          )?.env?.VERIFY_UNREADABLE === "warn",
      },
      {
        afterDeploy: true,
        fullHistory: 0,
        verifies: true,
        smokeWaits: true,
        warnsWhenUnreadable: true,
      },
      workflow,
    );
  }
});

const DEPLOYED_AS = {
  ".github/workflows/build-lore-api.yml": "lore-api",
  ".github/workflows/build-stations.yml": "lore-stations",
  ".github/workflows/build-mcp-server.yml": "lore-mcp-gateway",
  ".github/workflows/build-ui.yml": "lore-ui",
  ".github/workflows/build-agent-image.yml": "lore-agent",
};

test("every umbrella deploy workflow files its deploy-failed issue on main when the build, tag bump or rollout check fails", () => {
  for (const workflow of UMBRELLA_DEPLOY_WORKFLOWS) {
    const jobs = jobsOf(workflow);
    const job = jobs["report-failure"];
    const watched = ["build", "deploy", ...(jobs.verify ? ["verify"] : [])];

    assert.deepEqual(
      {
        needs: job?.needs,
        onFailure: /&& failure\(\)$/.test(job?.if ?? ""),
        issues: job?.permissions.issues,
        reports: stepRuns(
          job,
          `report-deploy-failure.sh ${DEPLOYED_AS[workflow]} `,
        ),
      },
      { needs: watched, onFailure: true, issues: "write", reports: true },
      workflow,
    );
  }
});

test("the hourly catch-up may restart builds and file issues, and covers every umbrella deploy workflow under the name its failure issue uses", async () => {
  const { SERVICES } = await import("./deploy-catch-up.mjs");
  const workflow = parse(
    readFileSync(".github/workflows/deploy-catch-up.yml", "utf-8"),
  );
  const job = workflow.jobs["catch-up"];

  assert.deepEqual(
    {
      scheduled: workflow.on.schedule.length > 0,
      permissions: [job.permissions.actions, job.permissions.issues],
      runs: stepRuns(job, "node scripts/ci/deploy-catch-up.mjs"),
      covered: SERVICES.map((entry) => [
        `.github/workflows/${entry.workflow}`,
        entry.service,
      ]).sort(),
    },
    {
      scheduled: true,
      permissions: ["write", "write"],
      runs: true,
      covered: UMBRELLA_DEPLOY_WORKFLOWS.map((path) => [
        path,
        DEPLOYED_AS[path],
      ]).sort(),
    },
  );
});

test("each call of the shared build uploads and merges only its own digests, so one workflow can build several stages", () => {
  const jobs = jobsOf(".github/workflows/_build-image.yml");
  const upload = jobs.build.steps.find((step) => step.name === "Upload digest");
  const download = jobs.merge.steps.find(
    (step) => step.name === "Download digests",
  );
  const perCall = "digest-${{ inputs.target || 'image' }}-";

  assert.deepEqual(
    [upload.with.name, download.with.pattern],
    [`${perCall}\${{ matrix.suffix }}`, `${perCall}*`],
  );
});
