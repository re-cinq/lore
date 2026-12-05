import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const LAUNCHER = resolve("scripts/lore-mcp-launcher.sh");
const LATEST = "-y --loglevel=error @re-cinq/lore-mcp@latest";
const CACHED = `--offline ${LATEST}`;

const FAKE_NPX = `#!/bin/bash
echo "$*" >> "$FAKE_DIR/calls"
echo "$npm_config_fetch_timeout $npm_config_fetch_retries" >> "$FAKE_DIR/timeouts"
command -v node >> "$FAKE_DIR/nodes"
step="$(head -1 "$FAKE_DIR/plan")"
sed -i.bak 1d "$FAKE_DIR/plan"
case "$step" in
  serve) read -r line; echo "answer to $line"; echo "adapter ready" >&2; exit 0 ;;
  crash) echo "adapter broke" >&2; exit 3 ;;
  chatty) seq 1 300 >&2; exit 0 ;;
  hang) echo $$ > "$FAKE_DIR/pid"; exec sleep 30 ;;
  *) echo "npm error code $step" >&2; echo "npm error more detail" >&2; exit 1 ;;
esac
`;

function fakeNpx(plan) {
  const dir = mkdtempSync(join(tmpdir(), "lore-launcher-"));

  writeFileSync(join(dir, "plan"), `${plan.join("\n")}\n`);
  writeFileSync(join(dir, "npx"), FAKE_NPX);
  chmodSync(join(dir, "npx"), 0o755);

  return {
    dir,
    env: { PATH: process.env.PATH, FAKE_DIR: dir, LORE_NPX: join(dir, "npx") },
    lines: (name) => readFileSync(join(dir, name), "utf8").trim().split("\n"),
  };
}

function launch(plan, extraEnv = {}) {
  const fake = fakeNpx(plan);
  const run = spawnSync(LAUNCHER, [], {
    env: { ...fake.env, ...extraEnv },
    input: "initialize\n",
    encoding: "utf8",
  });

  return {
    ...run,
    calls: existsSync(join(fake.dir, "calls")) ? fake.lines("calls") : [],
    fake,
  };
}

function loreLinesOf(stderr) {
  return stderr.split("\n").filter((line) => line.startsWith("[lore]"));
}

test("starts @re-cinq/lore-mcp@latest with npx -y --loglevel=error, a 5000 ms fetch timeout and 0 retries", () => {
  const run = launch(["serve"]);

  assert.deepEqual(run.calls, [LATEST]);
  assert.deepEqual(run.fake.lines("timeouts"), ["5000 0"]);
});

test("hands the adapter its stdin, and passes on its stdout, stderr and exit 0", () => {
  const run = launch(["serve"]);

  assert.equal(run.stdout, "answer to initialize\n");
  assert.equal(run.stderr, "adapter ready\n");
  assert.equal(run.status, 0);
});

test("starts the cached release with npx --offline when the registry fails with ETIMEDOUT, ECONNREFUSED or ENOTFOUND", () => {
  for (const code of ["ETIMEDOUT", "ECONNREFUSED", "ENOTFOUND"]) {
    const run = launch([code, "serve"]);

    assert.deepEqual(run.calls, [LATEST, CACHED]);
    assert.equal(run.stdout, "answer to initialize\n");
    assert.equal(run.status, 0);
    assert.deepEqual(loreLinesOf(run.stderr), []);
  }
});

test("exits 1 with one [lore] line naming ETIMEDOUT and ENOTCACHED when the registry is silent and nothing is cached", () => {
  const run = launch(["ETIMEDOUT", "ENOTCACHED"]);

  assert.equal(run.status, 1);
  assert.equal(run.stdout, "");
  assert.deepEqual(loreLinesOf(run.stderr), [
    "[lore] Lore did not start: npm could not fetch @re-cinq/lore-mcp@latest (ETIMEDOUT) and holds no cached release of it (ENOTCACHED). Start a new session once npm can fetch it.",
  ]);
});

test("tries @latest once more when npx fails with ENOTEMPTY, and starts", () => {
  const run = launch(["ENOTEMPTY", "serve"]);

  assert.deepEqual(run.calls, [LATEST, LATEST]);
  assert.equal(run.stdout, "answer to initialize\n");
  assert.equal(run.status, 0);
});

test("starts the cached release after a second ENOTEMPTY, with no third try of @latest", () => {
  const run = launch(["ENOTEMPTY", "ENOTEMPTY", "serve"]);

  assert.deepEqual(run.calls, [LATEST, LATEST, CACHED]);
  assert.equal(run.status, 0);
});

test("exits 1 naming ENOTEMPTY when two tries and the cached release all fail", () => {
  const run = launch(["ENOTEMPTY", "ENOTEMPTY", "ENOTCACHED"]);

  assert.equal(run.status, 1);
  assert.match(
    loreLinesOf(run.stderr).join("\n"),
    /\(ENOTEMPTY\).*\(ENOTCACHED\)/,
  );
  assert.equal(loreLinesOf(run.stderr).length, 1);
});

test("exits 3 with the adapter's stderr and starts nothing again when the adapter itself exits 3", () => {
  const run = launch(["crash", "serve"]);

  assert.equal(run.status, 3);
  assert.deepEqual(run.calls, [LATEST]);
  assert.equal(run.stderr, "adapter broke\n");
});

test("starts nothing again when the adapter's own exit is reported as npm error code 3", () => {
  const run = launch(["3", "serve"]);

  assert.deepEqual(run.calls, [LATEST]);
  assert.equal(run.status, 1);
  assert.deepEqual(loreLinesOf(run.stderr), []);
});

test("starts the cached release when npm fails with EACCES, which is no registry error", () => {
  const run = launch(["EACCES", "serve"]);

  assert.deepEqual(run.calls, [LATEST, CACHED]);
  assert.equal(run.status, 0);
  assert.deepEqual(loreLinesOf(run.stderr), []);
});

test("passes on all 300 lines an adapter writes to stderr, in order", () => {
  const run = launch(["chatty"]);

  assert.equal(
    run.stderr,
    `${Array.from({ length: 300 }, (_, at) => at + 1).join("\n")}\n`,
  );
  assert.equal(run.status, 0);
});

test("exits 1 with one [lore] line naming the path when LORE_NPX points at no file, and runs nothing", () => {
  const fake = fakeNpx(["serve"]);
  const gone = join(fake.dir, "gone", "npx");
  const run = spawnSync(LAUNCHER, [], {
    env: { ...fake.env, LORE_NPX: gone },
    input: "initialize\n",
    encoding: "utf8",
  });

  assert.equal(run.status, 1);
  assert.equal(run.stdout, "");
  assert.equal(
    run.stderr,
    `[lore] Lore did not start: there is no npx at ${gone}. Run 'npx -y @re-cinq/lore-mcp@latest setup' again.\n`,
  );
  assert.equal(existsSync(join(fake.dir, "calls")), false);
});

test("exits 1 with a [lore] line and runs nothing when no temporary folder can be made", () => {
  const run = launch(["serve"], { TMPDIR: "/nonexistent/lore-launcher" });

  assert.equal(run.status, 1);
  assert.deepEqual(loreLinesOf(run.stderr), [
    "[lore] Lore did not start: no temporary folder could be made.",
  ]);
  assert.equal(run.stdout, "");
});

test("puts the folder of LORE_NODE first on the PATH npx runs with", () => {
  const nodeDir = mkdtempSync(join(tmpdir(), "lore-launcher-node-"));

  writeFileSync(join(nodeDir, "node"), "#!/bin/bash\n");
  chmodSync(join(nodeDir, "node"), 0o755);
  const run = launch(["serve"], { LORE_NODE: join(nodeDir, "node") });

  assert.deepEqual(run.fake.lines("nodes"), [join(nodeDir, "node")]);
});

test("runs the npx on the PATH when LORE_NPX is not set", () => {
  const fake = fakeNpx(["serve"]);
  const run = spawnSync(LAUNCHER, [], {
    env: { PATH: `${fake.dir}:${process.env.PATH}`, FAKE_DIR: fake.dir },
    input: "initialize\n",
    encoding: "utf8",
  });

  assert.equal(run.stdout, "answer to initialize\n");
  assert.deepEqual(fake.lines("calls"), [LATEST]);
});

test("stops the adapter when the launcher is sent SIGTERM", async () => {
  const fake = fakeNpx(["hang"]);
  const launcher = spawn(LAUNCHER, [], { env: fake.env, stdio: "ignore" });

  while (!existsSync(join(fake.dir, "pid"))) {
    await new Promise((done) => setTimeout(done, 20));
  }
  const adapterPid = Number(fake.lines("pid")[0]);

  launcher.kill("SIGTERM");
  await new Promise((done) => launcher.on("exit", done));

  assert.throws(() => process.kill(adapterPid, 0), { code: "ESRCH" });
});

test("exits 1 with one [lore] line when the real npx meets a registry on a closed port and an empty cache", () => {
  const cache = mkdtempSync(join(tmpdir(), "lore-launcher-cache-"));
  const run = spawnSync(LAUNCHER, [], {
    env: {
      PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
      HOME: cache,
      npm_config_cache: cache,
      npm_config_registry: "http://127.0.0.1:9/",
    },
    input: "",
    encoding: "utf8",
  });

  assert.equal(run.status, 1);
  assert.equal(run.stdout, "");
  assert.deepEqual(loreLinesOf(run.stderr), [
    "[lore] Lore did not start: npm could not fetch @re-cinq/lore-mcp@latest (ECONNREFUSED) and holds no cached release of it (ENOTCACHED). Start a new session once npm can fetch it.",
  ]);
});
