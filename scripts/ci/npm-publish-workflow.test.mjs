import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const TEXT = readFileSync(".github/workflows/npm-publish.yml", "utf8");
const WORKFLOW = parse(TEXT);
const JOB = WORKFLOW.jobs.publish;
const STEPS = JOB.steps;
const commands = STEPS.map((step) => step.run ?? step.uses);

function position(fragment) {
  return commands.findIndex((command) => command.includes(fragment));
}

function ranWithNpm(script, npm, env) {
  const bin = mkdtempSync(join(tmpdir(), "npm-publish-"));

  writeFileSync(join(bin, "npm"), `#!/bin/sh\n${npm}\n`);
  chmodSync(join(bin, "npm"), 0o755);
  const { stdout } = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", script],
    {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        PACKAGE_NAME: "@re-cinq/lore-sdk",
        ...env,
      },
      encoding: "utf8",
    },
  );

  rmSync(bin, { recursive: true });

  return stdout.trim();
}

function published(env) {
  return ranWithNpm(
    STEPS[position("npm publish")].run,
    'echo "token=${NODE_AUTH_TOKEN-unset} args=$*"',
    { DIST_TAG: "latest", ...env },
  );
}

function firstPublish(answer, exitCode) {
  const output = mkdtempSync(join(tmpdir(), "npm-publish-output-"));
  const printed = ranWithNpm(
    STEPS[position('echo "first_publish=true"')].run,
    `echo "asked=$*" >&2\ncat <<'ANSWER'\n${answer}\nANSWER\nexit ${exitCode}`,
    { GITHUB_OUTPUT: join(output, "out") },
  );
  const kept = readFileSync(join(output, "out"), "utf8").trim();

  rmSync(output, { recursive: true });

  return { printed, kept };
}

const PUBLISH_ARGS =
  "args=publish --workspace @re-cinq/lore-sdk --provenance --access public --tag latest";

test("runs on v* tags and by hand, with read-only contents and an identity token for the publishing job alone", () => {
  assert.deepEqual(
    {
      tags: WORKFLOW.on.push.tags,
      byHand: Object.keys(WORKFLOW.on.workflow_dispatch.inputs),
      workflow: WORKFLOW.permissions,
      job: JOB.permissions,
    },
    {
      tags: ["v*"],
      byHand: ["tag"],
      workflow: { contents: "read" },
      job: { contents: "read", "id-token": "write" },
    },
  );
});

test("stamps the version, builds, checks the manifest against the tag and only then publishes", () => {
  const order = [
    position("npm install -g npm@^11.5.1"),
    position("npm ci --ignore-scripts"),
    position("stamp-npm-version.mjs stamp"),
    position('npm run "${BUILD_SCRIPT}"'),
    position("stamp-npm-version.mjs check"),
    position("npm publish"),
  ];

  assert.deepEqual(
    { found: order.every((at) => at !== -1), order },
    { found: true, order: order.toSorted((a, b) => a - b) },
  );
});

test("publishes with provenance, public access and the stamped dist-tag, and nothing for a version npm holds", () => {
  const skippable = [
    'npm run "${BUILD_SCRIPT}"',
    "stamp-npm-version.mjs check",
    "npm publish",
  ];

  assert.deepEqual(
    {
      publish: published({}),
      skipped: skippable.map((fragment) => STEPS[position(fragment)].if),
    },
    {
      publish: `token=unset ${PUBLISH_ARGS}`,
      skipped: skippable.map(() => "steps.stamp.outputs.skip != 'true'"),
    },
  );
});

test("tells a first publish from npm's 404 for the package, in a step of the workflow file itself", () => {
  const step = STEPS[position('echo "first_publish=true"')];

  assert.deepEqual(
    {
      id: step.id,
      asks: step.run.includes('npm view "${PACKAGE_NAME}" versions --json'),
      beforePublish:
        position('echo "first_publish=true"') < position("npm publish"),
      never: firstPublish(
        '{\n  "error": {\n    "code": "E404",\n    "summary": "Not Found"\n  }\n}',
        1,
      ),
      compact: firstPublish('{"error":{"code":"E404"}}', 1),
    },
    {
      id: "first",
      asks: true,
      beforePublish: true,
      never: { printed: "first_publish=true", kept: "first_publish=true" },
      compact: { printed: "first_publish=true", kept: "first_publish=true" },
    },
  );
});

test("tells no first publish for versions npm holds, an empty list, another error, or no answer", () => {
  const not = { printed: "first_publish=false", kept: "first_publish=false" };

  assert.deepEqual(
    [
      firstPublish('["2.4.0", "2.5.0"]', 0),
      firstPublish('"2.5.0"', 0),
      firstPublish("[]", 0),
      firstPublish('{"error":{"code":"E500"}}', 1),
      firstPublish("", 1),
    ],
    [not, not, not, not, not],
  );
});

test("hands the publish step the NPM_TOKEN secret for a first publish alone, and publishes with it", () => {
  assert.deepEqual(
    {
      handed: STEPS[position("npm publish")].env.FIRST_PUBLISH_TOKEN,
      published: published({ FIRST_PUBLISH_TOKEN: "short-lived" }),
      overPlaceholder: published({
        NODE_AUTH_TOKEN: "placeholder",
        FIRST_PUBLISH_TOKEN: "short-lived",
      }),
    },
    {
      handed:
        "${{ steps.first.outputs.first_publish == 'true' && secrets.NPM_TOKEN || '' }}",
      published: `token=short-lived ${PUBLISH_ARGS}`,
      overPlaceholder: `token=short-lived ${PUBLISH_ARGS}`,
    },
  );
});

test("publishes without a token when it is handed none, keeping the NODE_AUTH_TOKEN the job already has", () => {
  assert.deepEqual(
    [
      published({ FIRST_PUBLISH_TOKEN: "" }),
      published({}),
      published({ NODE_AUTH_TOKEN: "placeholder", FIRST_PUBLISH_TOKEN: "" }),
    ],
    [
      `token=unset ${PUBLISH_ARGS}`,
      `token=unset ${PUBLISH_ARGS}`,
      `token=placeholder ${PUBLISH_ARGS}`,
    ],
  );
});

test("names the npm token in the publish step alone, keeps no git credentials and runs no install scripts", () => {
  const checkout = STEPS.find((step) =>
    step.uses?.startsWith("actions/checkout@"),
  );

  assert.deepEqual(
    {
      tokens: STEPS.filter((step) =>
        /NPM_TOKEN|NODE_AUTH_TOKEN|secrets\./.test(JSON.stringify(step)),
      ).map((step) => step.name),
      jobEnv: /NPM_TOKEN|NODE_AUTH_TOKEN|secrets\./.test(
        JSON.stringify(JOB.env),
      ),
      credentials: checkout.with["persist-credentials"],
      installs: commands.filter((command) =>
        /npm (ci|install)\b/.test(command),
      ),
    },
    {
      tokens: ["Publish"],
      jobEnv: false,
      credentials: false,
      installs: ["npm install -g npm@^11.5.1", "npm ci --ignore-scripts"],
    },
  );
});

test("pins every action by a full commit sha", () => {
  const actions = STEPS.flatMap((step) => (step.uses ? [step.uses] : []));

  assert.deepEqual(
    actions.filter((action) => !/@[0-9a-f]{40}$/.test(action)),
    [],
  );
});

test("hands the stamp step what npm view printed, keeps what it prints as step outputs, and publishes under the stamped dist-tag", () => {
  const stamp = STEPS[position("stamp-npm-version.mjs stamp")];
  const publish = STEPS[position("npm publish")];

  assert.deepEqual(
    {
      id: stamp.id,
      released: stamp.run.includes(
        'RELEASED="$(npm view "${PACKAGE_NAME}" versions --json 2>/dev/null || true)"',
      ),
      exported: stamp.run.includes("export RELEASED"),
      outputs: stamp.run.includes('| tee -a "$GITHUB_OUTPUT"'),
      distTag: publish.env.DIST_TAG,
    },
    {
      id: "stamp",
      released: true,
      exported: true,
      outputs: true,
      distTag: "${{ steps.stamp.outputs.dist_tag }}",
    },
  );
});

test("checks out the tag it publishes, the pushed one or the one given by hand", () => {
  assert.equal(
    STEPS[position("actions/checkout")].with.ref,
    "${{ inputs.tag || github.ref }}",
  );
});

test("is one job that publishes @re-cinq/lore-sdk from libs/sdk and @re-cinq/lore-mcp from apps/mcp-server, neither stopping the other", () => {
  assert.deepEqual(
    {
      jobs: Object.keys(WORKFLOW.jobs),
      failFast: JOB.strategy["fail-fast"],
      packages: JOB.strategy.matrix.include,
      env: JOB.env,
    },
    {
      jobs: ["publish"],
      failFast: false,
      packages: [
        {
          package: "@re-cinq/lore-sdk",
          dir: "libs/sdk",
          script: "build",
        },
        {
          package: "@re-cinq/lore-mcp",
          dir: "apps/mcp-server",
          script: "prepack",
        },
      ],
      env: {
        TAG: "${{ inputs.tag || github.ref_name }}",
        PACKAGE_DIR: "${{ matrix.dir }}",
        PACKAGE_NAME: "${{ matrix.package }}",
        BUILD_SCRIPT: "${{ matrix.script }}",
      },
    },
  );
});

test("names each package by the name in its manifest, and builds lore-mcp with the prepack that bundles it and stages the .vsix", () => {
  const manifests = JOB.strategy.matrix.include.map(({ dir }) =>
    JSON.parse(readFileSync(`${dir}/package.json`, "utf8")),
  );

  assert.deepEqual(
    {
      names: manifests.map((manifest) => manifest.name),
      private: manifests.map((manifest) => manifest.private ?? false),
      build: STEPS[position('npm run "${BUILD_SCRIPT}"')].run,
      prepack: manifests[1].scripts.prepack,
    },
    {
      names: JOB.strategy.matrix.include.map((entry) => entry.package),
      private: [false, false],
      build: 'npm run "${BUILD_SCRIPT}" --workspace "${PACKAGE_NAME}"',
      prepack: "npm run bundle && node scripts/stage-assets.mjs",
    },
  );
});

test("stamps and checks the manifest of the package the matrix entry names, against the tag", () => {
  const stamp = STEPS[position("stamp-npm-version.mjs stamp")];
  const check = STEPS[position("stamp-npm-version.mjs check")];

  assert.deepEqual(
    {
      stamp: stamp.run.includes(
        'node scripts/ci/stamp-npm-version.mjs stamp "${PACKAGE_DIR}" "${TAG}"',
      ),
      check: check.run,
    },
    {
      stamp: true,
      check:
        'node scripts/ci/stamp-npm-version.mjs check "${PACKAGE_DIR}" "${TAG}"',
    },
  );
});
