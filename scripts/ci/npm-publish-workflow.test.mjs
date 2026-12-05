import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

const TEXT = readFileSync(".github/workflows/npm-publish.yml", "utf8");
const WORKFLOW = parse(TEXT);
const STEPS = WORKFLOW.jobs.sdk.steps;
const commands = STEPS.map((step) => step.run ?? step.uses);

function position(fragment) {
  return commands.findIndex((command) => command.includes(fragment));
}

test("runs on v* tags and by hand, with read-only contents and an identity token for the publishing job alone", () => {
  assert.deepEqual(
    {
      tags: WORKFLOW.on.push.tags,
      byHand: Object.keys(WORKFLOW.on.workflow_dispatch.inputs),
      workflow: WORKFLOW.permissions,
      job: WORKFLOW.jobs.sdk.permissions,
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
    position("npm run build"),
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
    "npm run build",
    "stamp-npm-version.mjs check",
    "npm publish",
  ];

  assert.deepEqual(
    {
      publish: STEPS[position("npm publish")].run,
      skipped: skippable.map((fragment) => STEPS[position(fragment)].if),
    },
    {
      publish:
        'npm publish --workspace "${PACKAGE_NAME}" --provenance --access public --tag "${DIST_TAG}"',
      skipped: skippable.map(() => "steps.stamp.outputs.skip != 'true'"),
    },
  );
});

test("holds no npm token, keeps no git credentials and runs no install scripts", () => {
  const checkout = STEPS.find((step) =>
    step.uses?.startsWith("actions/checkout@"),
  );

  assert.deepEqual(
    {
      tokens: /NPM_TOKEN|NODE_AUTH_TOKEN|secrets\./.test(
        JSON.stringify(WORKFLOW),
      ),
      credentials: checkout.with["persist-credentials"],
      installs: commands.filter((command) =>
        /npm (ci|install)\b/.test(command),
      ),
    },
    {
      tokens: false,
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
