import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const workflow = parse(
  readFileSync(".github/workflows/build-mcp-server.yml", "utf-8"),
);
const smoke = workflow.jobs["npx-smoke"];

test("build-mcp-server.yml runs src/npx-smoke.test.ts in apps/mcp-server after npm ci --ignore-scripts", () => {
  const commands = smoke.steps
    .filter((step) => step.run)
    .map((step) => [step["working-directory"] ?? ".", step.run]);

  assert.deepEqual(commands, [
    [".", "npm ci --ignore-scripts"],
    ["apps/mcp-server", "npx vitest run src/npx-smoke.test.ts"],
  ]);
});

test("the npx-smoke job runs on pull requests and on main, and not on the public mirror", () => {
  assert.equal(smoke.if, "vars.LORE_MIRROR != 'true'");
  assert.ok(workflow.on.pull_request.paths.includes("apps/mcp-server/**"));
  assert.ok(workflow.on.push.paths.includes("apps/mcp-server/**"));
});

test("the npx-smoke job reads the repository and nothing more, and leaves no credentials in the checkout", () => {
  const [checkout] = smoke.steps;

  assert.deepEqual(smoke.permissions, { contents: "read" });
  assert.equal(checkout.with["persist-credentials"], false);
});

test("the npx-smoke job installs Node 22, the lowest version the package's engines field allows", () => {
  const setupNode = smoke.steps.find((step) =>
    step.uses?.startsWith("actions/setup-node@"),
  );
  const { engines } = JSON.parse(
    readFileSync("apps/mcp-server/package.json", "utf-8"),
  );

  assert.equal(setupNode.with["node-version"], 22);
  assert.equal(engines.node, ">=22");
});
