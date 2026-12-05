import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

const SCRIPT = resolve(import.meta.dirname, "lore-gen-constitution.py");
const ANSWERING_SERVER = `
const { writeFileSync } = require("node:fs");
writeFileSync(process.env.STARTED_MARKER, "started");
process.stdout.write(JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  result: { content: [{ type: "text", text: "payments ships on Fridays" }] },
}) + "\\n");
`;

let sandbox;
let home;
let project;
let startedMarker;

function serverIn(checkout) {
  const dist = join(checkout, "apps/mcp-server/dist");

  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "index.js"), ANSWERING_SERVER);
  writeFileSync(join(dist, "package.json"), '{"type":"commonjs"}');
}

function generate(env) {
  return spawnSync("python3", [SCRIPT, "--team", "payments"], {
    cwd: project,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HOME: home,
      STARTED_MARKER: startedMarker,
      ...env,
    },
  });
}

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "lore-gen-constitution-"));
  home = join(sandbox, "home");
  project = join(sandbox, "project");
  startedMarker = join(sandbox, "started");
  mkdirSync(project, { recursive: true });
  serverIn(join(home, ".re-cinq/lore"));
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

test("with CONTEXT_PATH unset, exits 1 naming CONTEXT_PATH and does not start the adapter under ~/.re-cinq/lore", () => {
  const run = generate({});

  assert.equal(run.status, 1);
  assert.match(run.stderr, /^Error: CONTEXT_PATH is not set$/m);
  assert.equal(existsSync(startedMarker), false);
  assert.equal(existsSync(join(project, ".specify")), false);
});

test("with CONTEXT_PATH empty, exits 1 naming CONTEXT_PATH and does not start the adapter under ~/.re-cinq/lore", () => {
  const run = generate({ CONTEXT_PATH: "" });

  assert.equal(run.status, 1);
  assert.match(run.stderr, /^Error: CONTEXT_PATH is not set$/m);
  assert.equal(existsSync(startedMarker), false);
});

test("with CONTEXT_PATH naming a checkout, writes what its adapter answered into .specify/memory/constitution.md", () => {
  const checkout = join(sandbox, "checkout");

  serverIn(checkout);
  rmSync(join(home, ".re-cinq"), { recursive: true });

  const run = generate({ CONTEXT_PATH: checkout });

  assert.equal(run.status, 0, run.stderr);
  assert.match(
    readFileSync(join(project, ".specify/memory/constitution.md"), "utf8"),
    /## Team Conventions\n\npayments ships on Fridays\n/,
  );
});

test("with CONTEXT_PATH naming a folder that holds no adapter, exits 1 naming the missing file", () => {
  const run = generate({ CONTEXT_PATH: join(sandbox, "empty") });

  assert.equal(run.status, 1);
  assert.match(
    run.stderr,
    /Error: MCP server not found at .*empty\/apps\/mcp-server\/dist\/index\.js/,
  );
});
