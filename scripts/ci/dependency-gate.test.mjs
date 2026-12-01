import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";

import {
  auditFindings,
  symlinkedFiles,
  hasSha512,
  bundlingParent,
  changedFields,
  gitSourceAllowed,
  cell,
  errorAnnotation,
  goSumChanges,
  integrityProblem,
  judgeLockfile,
  lockfileChanges,
  lockfileFormatProblem,
  lockfileSection,
  newFindings,
  newGitCommits,
  newInstallScripts,
  parseAuditOutput,
  policyProblems,
  relevantChanges,
  sourceProblem,
} from "./dependency-gate.mjs";

const POLICY = {
  failOnSeverity: "high",
  registry: "https://registry.npmjs.org/",
  gitSources: ["git+ssh://git@github.com/re-cinq/"],
  gitCommits: [],
  installScripts: [],
  ignoredAdvisories: [],
};
const INTEGRITY = `sha512-${"A".repeat(86)}==`;
const OTHER_INTEGRITY = `sha512-${"B".repeat(86)}==`;
const COMMIT = "bf91b7ea649169b5ad801ece8b95cc90cabe2a3e";

function lock(packages) {
  return {
    lockfileVersion: 3,
    packages: { "": { name: "root" }, ...packages },
  };
}

function registryEntry(name, version, extra = {}) {
  return {
    version,
    resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
    integrity: INTEGRITY,
    ...extra,
  };
}

function audit(vulnerabilities) {
  return { auditReportVersion: 2, vulnerabilities };
}

function advisory(name, id, severity) {
  return {
    [name]: {
      name,
      severity,
      via: [
        {
          source: 1,
          name,
          title: `${name} issue`,
          url: `https://github.com/advisories/${id}`,
          severity,
        },
      ],
      nodes: [`node_modules/${name}`],
    },
  };
}

function dependencyReviewJob() {
  const workflow = parse(
    readFileSync(".github/workflows/pr-checks.yml", "utf8"),
  );

  return workflow.jobs["dependency-review"];
}

test("lockfileChanges lists added, upgraded and removed packages", () => {
  const base = lock({
    "node_modules/a": registryEntry("a", "1.0.0"),
    "node_modules/gone": registryEntry("gone", "1.0.0"),
  });
  const head = lock({
    "node_modules/a": registryEntry("a", "1.1.0"),
    "node_modules/b/node_modules/c": registryEntry("c", "2.0.0"),
  });
  const changes = lockfileChanges(base, head);

  assert.deepEqual(
    changes.added.map((item) => item.name),
    ["c"],
  );
  assert.deepEqual(
    changes.changed.map((item) => [item.name, item.before.version]),
    [["a", "1.0.0"]],
  );
  assert.deepEqual(
    changes.removed.map((item) => item.name),
    ["gone"],
  );
});

test("lockfileChanges leaves out a workspace link the change adds", () => {
  const head = lock({
    "node_modules/@re-cinq/lore-new": { resolved: "libs/new", link: true },
  });

  assert.deepEqual(lockfileChanges(lock({}), head).added, []);
});

test("lockfileChanges counts a new integrity hash on the same version as a change", () => {
  const base = lock({ "node_modules/a": registryEntry("a", "1.0.0") });
  const head = lock({
    "node_modules/a": registryEntry("a", "1.0.0", {
      integrity: OTHER_INTEGRITY,
    }),
  });

  assert.equal(lockfileChanges(base, head).changed.length, 1);
});

test("lockfileChanges counts an install script appearing on the same version as a change", () => {
  const base = lock({ "node_modules/a": registryEntry("a", "1.0.0") });
  const head = lock({
    "node_modules/a": registryEntry("a", "1.0.0", { hasInstallScript: true }),
  });

  assert.equal(lockfileChanges(base, head).changed.length, 1);
});

test("lockfileFormatProblem rejects a version 1 lockfile and accepts version 3", () => {
  assert.match(
    lockfileFormatProblem({ lockfileVersion: 1, dependencies: {} }),
    /regenerate/,
  );
  assert.equal(lockfileFormatProblem(lock({})), null);
});

test("lockfileFormatProblem rejects a lockfile that has no packages map, whatever its version", () => {
  assert.match(
    lockfileFormatProblem({ lockfileVersion: 3 }),
    /no packages map/,
  );
});

test("sourceProblem accepts a registry package and one whose resolved npm left out", () => {
  assert.equal(sourceProblem(registryEntry("a", "1.0.0"), POLICY), null);
  assert.equal(
    sourceProblem({ version: "1.0.0", integrity: INTEGRITY }, POLICY),
    null,
  );
});

test("sourceProblem rejects a tarball from another host", () => {
  assert.match(
    sourceProblem(
      { resolved: "https://evil.example/a.tgz", integrity: INTEGRITY },
      POLICY,
    ),
    /resolved outside/,
  );
});

test("sourceProblem allows a git dependency only from an allowed owner pinned to a full commit", () => {
  const allowed = `git+ssh://git@github.com/re-cinq/planning-station.git#${COMMIT}`;

  assert.equal(sourceProblem({ resolved: allowed }, POLICY), null);
  assert.match(
    sourceProblem(
      {
        resolved: "git+ssh://git@github.com/re-cinq/planning-station.git#main",
      },
      POLICY,
    ),
    /not pinned/,
  );
  assert.match(
    sourceProblem(
      { resolved: `git+ssh://git@github.com/someone/x.git#${COMMIT}` },
      POLICY,
    ),
    /not allowed/,
  );
});

test("integrityProblem fails an added package without a sha512 hash", () => {
  assert.match(
    integrityProblem({ entry: { version: "1.0.0" } }),
    /no sha512 integrity/,
  );
});

test("integrityProblem fails a changed package that loses the hash it had", () => {
  const item = {
    entry: { version: "1.1.0" },
    before: registryEntry("a", "1.0.0"),
  };

  assert.match(integrityProblem(item), /no sha512 integrity/);
});

test("integrityProblem passes a bump of an old entry that never had a hash", () => {
  const item = { entry: { version: "7.0.3" }, before: { version: "7.0.2" } };

  assert.equal(integrityProblem(item), null);
});

test("integrityProblem passes a hashed package and a pinned git dependency", () => {
  assert.equal(integrityProblem({ entry: registryEntry("a", "1.0.0") }), null);
  assert.equal(
    integrityProblem({
      entry: { resolved: `git+ssh://git@github.com/re-cinq/x.git#${COMMIT}` },
    }),
    null,
  );
});

test("integrityProblem passes a bundled entry that carries no hash", () => {
  assert.equal(
    integrityProblem({ entry: { version: "1.0.0", inBundle: true } }),
    null,
  );
});

test("newInstallScripts flags a new package with an install script and passes one the base already ran", () => {
  const base = lock({
    "node_modules/esbuild": registryEntry("esbuild", "0.1.0", {
      hasInstallScript: true,
    }),
  });
  const head = lock({
    "node_modules/esbuild": registryEntry("esbuild", "0.2.0", {
      hasInstallScript: true,
    }),
    "node_modules/stealer": registryEntry("stealer", "1.0.0", {
      hasInstallScript: true,
    }),
  });
  const flagged = newInstallScripts(lockfileChanges(base, head), base, POLICY);

  assert.deepEqual(
    flagged.map((item) => item.name),
    ["stealer"],
  );
});

test("newInstallScripts flags an install script that appears on a package's same version", () => {
  const base = lock({ "node_modules/a": registryEntry("a", "1.0.0") });
  const head = lock({
    "node_modules/a": registryEntry("a", "1.0.0", { hasInstallScript: true }),
  });

  assert.equal(
    newInstallScripts(lockfileChanges(base, head), base, POLICY).length,
    1,
  );
});

test("newInstallScripts passes a package the policy approved", () => {
  const head = lock({
    "node_modules/sharp": registryEntry("sharp", "1.0.0", {
      hasInstallScript: true,
    }),
  });
  const policy = { ...POLICY, installScripts: ["sharp"] };

  assert.deepEqual(
    newInstallScripts(lockfileChanges(lock({}), head), lock({}), policy),
    [],
  );
});

const STATION = "git+ssh://git@github.com/re-cinq/planning-station.git";
const OTHER_COMMIT = "0123456789abcdef0123456789abcdef01234567";

function gitEntry(commit) {
  return { version: "1.0.0", resolved: `${STATION}#${commit}` };
}

test("newGitCommits flags a git dependency the change adds and one it moves to another commit", () => {
  const base = lock({ "node_modules/moved": gitEntry(COMMIT) });
  const head = lock({
    "node_modules/moved": gitEntry(OTHER_COMMIT),
    "node_modules/added": gitEntry(COMMIT),
  });

  assert.deepEqual(
    newGitCommits(lockfileChanges(base, head), POLICY)
      .map((item) => item.path)
      .sort(),
    ["node_modules/added", "node_modules/moved"],
  );
});

test("newGitCommits passes a commit the policy approved and a git dependency whose commit stays", () => {
  const base = lock({ "node_modules/kept": gitEntry(COMMIT) });
  const head = lock({
    "node_modules/kept": { ...gitEntry(COMMIT), version: "1.0.1" },
    "node_modules/approved": gitEntry(OTHER_COMMIT),
  });
  const policy = { ...POLICY, gitCommits: [`${STATION}#${OTHER_COMMIT}`] };

  assert.deepEqual(newGitCommits(lockfileChanges(base, head), policy), []);
});

test("newGitCommits does not carry an approval over to another commit of the same package", () => {
  const head = lock({ "node_modules/approved": gitEntry(OTHER_COMMIT) });
  const policy = { ...POLICY, gitCommits: [`${STATION}#${COMMIT}`] };

  assert.equal(
    newGitCommits(lockfileChanges(lock({}), head), policy).length,
    1,
  );
});

test("judgeLockfile fails a new git dependency nobody approved, even with no install script recorded", () => {
  const result = judgeLockfile({
    baseLock: lock({}),
    headLock: lock({ "node_modules/station": gitEntry(COMMIT) }),
    baseAudit: audit({}),
    headAudit: audit({}),
    policy: POLICY,
  });

  assert.equal(result.problems.length, 1);
  assert.match(
    result.problems[0],
    /git dependency at a new commit .*gitCommits/,
  );
});

test("auditFindings keys each advisory by its GHSA id and package and keeps where it is installed", () => {
  const [finding] = auditFindings(
    audit(advisory("lodash", "GHSA-1111", "high")),
  );

  assert.equal(finding.key, "GHSA-1111 lodash");
  assert.deepEqual(finding.nodes, ["node_modules/lodash"]);
});

test("auditFindings skips the entries that only point at another vulnerable package", () => {
  const report = audit({
    ...advisory("lodash", "GHSA-1111", "high"),
    parent: {
      name: "parent",
      severity: "high",
      via: ["lodash"],
      nodes: ["node_modules/parent"],
    },
  });

  assert.deepEqual(
    auditFindings(report).map((finding) => finding.name),
    ["lodash"],
  );
});

test("parseAuditOutput returns a version 2 report", () => {
  const report = parseAuditOutput(JSON.stringify(audit({})));

  assert.deepEqual(report.vulnerabilities, {});
});

test("parseAuditOutput throws on npm's error answer, which npm prints with exit code 0", () => {
  const output = JSON.stringify({
    message: "request to registry failed",
    error: { summary: "", detail: "" },
  });

  assert.throws(() => parseAuditOutput(output), /no report/);
});

test("parseAuditOutput throws on output that is not JSON or not an audit report", () => {
  assert.throws(() => parseAuditOutput("npm ERR! network"), /no JSON/);
  assert.throws(() => parseAuditOutput(""), /no JSON/);
  assert.throws(() => parseAuditOutput("{}"), /no report/);
});

test("newFindings fails only on high or critical advisories the base did not have", () => {
  const base = auditFindings(audit(advisory("old", "GHSA-0000", "critical")));
  const head = auditFindings(
    audit({
      ...advisory("old", "GHSA-0000", "critical"),
      ...advisory("fresh", "GHSA-2222", "critical"),
      ...advisory("mild", "GHSA-3333", "moderate"),
    }),
  );
  const { blocking, reported } = newFindings(base, head, POLICY);

  assert.deepEqual(
    blocking.map((finding) => finding.id),
    ["GHSA-2222"],
  );
  assert.deepEqual(
    reported.map((finding) => finding.id),
    ["GHSA-3333"],
  );
});

test("newFindings lists an advisory the policy ignores apart instead of failing on it", () => {
  const head = auditFindings(audit(advisory("fresh", "GHSA-2222", "high")));
  const policy = {
    ...POLICY,
    ignoredAdvisories: [{ id: "GHSA-2222", reason: "not reachable" }],
  };
  const { blocking, ignored } = newFindings([], head, policy);

  assert.deepEqual(blocking, []);
  assert.deepEqual(
    ignored.map((finding) => finding.id),
    ["GHSA-2222"],
  );
});

test("policyProblems rejects an unknown threshold and an ignored advisory without a reason", () => {
  const problems = policyProblems({
    ...POLICY,
    failOnSeverity: "severe",
    ignoredAdvisories: [{ id: "GHSA-2222" }],
  });

  assert.equal(problems.length, 2);
});

test("policyProblems rejects missing or mistyped lists and a registry that is not https", () => {
  const problems = policyProblems({
    failOnSeverity: "high",
    registry: "http://registry.example/",
    gitSources: "re-cinq",
    ignoredAdvisories: [],
  });

  assert.equal(problems.length, 4);
  assert.ok(problems.includes("gitCommits must be a list of strings"));
});

test("judgeLockfile fails a change that adds a vulnerable package and lists the base's findings at the threshold", () => {
  const result = judgeLockfile({
    baseLock: lock({ "node_modules/old": registryEntry("old", "1.0.0") }),
    headLock: lock({
      "node_modules/old": registryEntry("old", "1.0.0"),
      "node_modules/fresh": registryEntry("fresh", "1.0.0"),
    }),
    baseAudit: audit({
      ...advisory("old", "GHSA-0000", "high"),
      ...advisory("mild", "GHSA-3333", "moderate"),
    }),
    headAudit: audit({
      ...advisory("old", "GHSA-0000", "high"),
      ...advisory("mild", "GHSA-3333", "moderate"),
      ...advisory("fresh", "GHSA-2222", "high"),
    }),
    policy: POLICY,
  });

  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /fresh.*GHSA-2222/);
  assert.deepEqual(
    result.baseline.map((finding) => finding.id),
    ["GHSA-0000"],
  );
});

test("judgeLockfile passes an upgrade from the registry that brings no new advisory", () => {
  const result = judgeLockfile({
    baseLock: lock({ "node_modules/a": registryEntry("a", "1.0.0") }),
    headLock: lock({ "node_modules/a": registryEntry("a", "1.1.0") }),
    baseAudit: audit({}),
    headAudit: audit({}),
    policy: POLICY,
  });

  assert.deepEqual(result.problems, []);
});

test("cell keeps lockfile text on one line and out of the table's columns", () => {
  assert.equal(cell("a\n::stop-commands::x|b`c"), "a ::stop-commands::x\\|b'c");
});

test("errorAnnotation escapes line breaks and percent signs so the data cannot start a command", () => {
  assert.equal(
    errorAnnotation("x\n::stop-commands::tok 100%"),
    "::error::x%0A::stop-commands::tok 100%25",
  );
});

test("lockfileSection writes no line that starts with a workflow command, whatever the paths say", () => {
  const changes = lockfileChanges(
    lock({}),
    lock({ "node_modules/x\n::warning::y": registryEntry("x", "1.0.0") }),
  );
  const section = lockfileSection("package-lock.json", {
    changes,
    ignored: [],
    reported: [],
    baseline: [],
    problems: ["node_modules/x\n::warning::y: bad"],
  });

  assert.equal(
    section.split("\n").some((line) => line.startsWith("::")),
    false,
  );
});

test("lockfileSection shows the note, the failures and the ignored and below-threshold advisories", () => {
  const finding = (id, severity) => ({
    id,
    severity,
    name: "a",
    title: "t",
    nodes: [],
  });
  const section = lockfileSection("package-lock.json", {
    note: "New lockfile: everything in it is judged as brought in by this change.",
    changes: { added: [], changed: [], removed: [] },
    ignored: [finding("GHSA-1111", "high")],
    reported: [finding("GHSA-2222", "low")],
    baseline: [finding("GHSA-3333", "critical")],
    problems: ["node_modules/a: no sha512 integrity hash\nx"],
  });

  assert.match(section, /New lockfile: everything in it/);
  assert.match(
    section,
    /\*\*Fails the check:\*\*\n\n- node_modules\/a: no sha512 integrity hash x/,
  );
  assert.match(section, /New advisories the policy ignores:\n\n[^<]*GHSA-1111/);
  assert.match(
    section,
    /New advisories below the failing threshold:\n\n[^<]*GHSA-2222/,
  );
  assert.match(
    section,
    /Already on the base, not this change: 1 finding\(s\)[^<]*<\/summary>\n\n[^<]*GHSA-3333/,
  );
});

test("relevantChanges picks lockfiles, go.sum and npm configuration and follows a move", () => {
  const changes = relevantChanges(
    [
      "M",
      "package-lock.json",
      "R097",
      "apps/web-ui/package-lock.json",
      "apps/web/package-lock.json",
      "A",
      "apps/x/.npmrc",
      "D",
      "apps/old/package-lock.json",
      "M",
      "apps/lore-code-trace/go.sum",
      "M",
      "README.md",
      "",
    ].join("\0"),
  );

  assert.deepEqual(changes, [
    { status: "M", baseFile: "package-lock.json", file: "package-lock.json" },
    {
      status: "R",
      baseFile: "apps/web-ui/package-lock.json",
      file: "apps/web/package-lock.json",
    },
    { status: "A", baseFile: null, file: "apps/x/.npmrc" },
    { status: "D", baseFile: "apps/old/package-lock.json", file: null },
    {
      status: "M",
      baseFile: "apps/lore-code-trace/go.sum",
      file: "apps/lore-code-trace/go.sum",
    },
  ]);
});

test("goSumChanges lists the go.sum lines a change adds and drops, go.mod hashes included", () => {
  const base =
    "gopkg.in/yaml.v3 v3.0.1 h1:x=\ngopkg.in/yaml.v3 v3.0.1/go.mod h1:y=\n";
  const head =
    "gopkg.in/yaml.v3 v3.0.1 h1:x=\ngopkg.in/yaml.v3 v3.0.1/go.mod h1:z=\n";

  assert.deepEqual(goSumChanges(base, head), {
    added: ["gopkg.in/yaml.v3 v3.0.1/go.mod h1:z="],
    removed: ["gopkg.in/yaml.v3 v3.0.1/go.mod h1:y="],
  });
});

test("the committed policy is valid and fails on high and critical advisories", () => {
  const policy = JSON.parse(
    readFileSync(".github/dependency-policy.json", "utf8"),
  );

  assert.deepEqual(policyProblems(policy), []);
  assert.equal(policy.failOnSeverity, "high");
});

test("pr-checks runs the gate as the dependency-review job on pull requests against HEAD^1", () => {
  const job = dependencyReviewJob();
  const run = job.steps.map((step) => step.run ?? "").join("\n");

  assert.equal(job.if, "github.event_name == 'pull_request'");
  assert.match(
    run,
    /node scripts\/ci\/dependency-gate\.mjs "\$\(git rev-parse HEAD\^1\)"/,
  );
  assert.equal(job["timeout-minutes"], 10);
});

test("the dependency-review job checks out the default merge commit, two commits deep", () => {
  const checkout = dependencyReviewJob().steps[0];

  assert.equal(checkout.with.ref, undefined);
  assert.equal(checkout.with["fetch-depth"], 2);
});

test("the dependency-review job installs nothing, so no dependency code runs in it", () => {
  const steps = dependencyReviewJob().steps;
  const run = steps.map((step) => step.run ?? "").join("\n");

  assert.doesNotMatch(run, /\b(npm|npx|yarn|pnpm)\b/);
  assert.equal(
    steps.some((step) => step.with?.cache),
    false,
  );
});

test("relevantChanges reads a path git would have quoted for its unusual characters", () => {
  const [change] = relevantChanges("A\0apps/ü\tx/.npmrc\0");

  assert.equal(change.file, "apps/ü\tx/.npmrc");
});

test("gitSourceAllowed rejects a path that climbs out of the allowed owner or hides behind escapes", () => {
  const policy = { gitSources: ["git+https://github.com/re-cinq/"] };

  assert.equal(
    gitSourceAllowed(`git+https://github.com/re-cinq/x.git#${COMMIT}`, policy),
    true,
  );
  assert.equal(
    gitSourceAllowed(
      `git+https://github.com/re-cinq/../evil/x.git#${COMMIT}`,
      policy,
    ),
    false,
  );
  assert.equal(
    gitSourceAllowed(
      `git+https://github.com/re-cinq/%2e%2e/evil/x.git#${COMMIT}`,
      policy,
    ),
    false,
  );
});

test("gitSourceAllowed rejects a host spelled differently from the prefix and a second fragment", () => {
  const policy = { gitSources: ["git+https://github.com/re-cinq/"] };

  assert.equal(
    gitSourceAllowed(`git+https://GitHub.com/re-cinq/x.git#${COMMIT}`, policy),
    false,
  );
  assert.equal(
    gitSourceAllowed(
      `git+https://github.com/re-cinq/x.git#${COMMIT}#${COMMIT}`,
      policy,
    ),
    false,
  );
});

test("bundlingParent finds the package that ships a bundled one, through bundled levels", () => {
  const head = lock({
    "node_modules/parent": registryEntry("parent", "9.9.9"),
    "node_modules/parent/node_modules/a": { version: "1.0.0", inBundle: true },
    "node_modules/parent/node_modules/a/node_modules/b": {
      version: "1.0.0",
      inBundle: true,
    },
  });

  assert.equal(
    bundlingParent("node_modules/parent/node_modules/a/node_modules/b", head)
      .version,
    "9.9.9",
  );
});

test("judgeLockfile fails a top-level package that calls itself bundled to skip the source checks", () => {
  const result = judgeLockfile({
    baseLock: lock({}),
    headLock: lock({
      "node_modules/sneaky": {
        version: "1.0.0",
        resolved: "https://evil.example/s.tgz",
        inBundle: true,
      },
    }),
    baseAudit: audit({}),
    headAudit: audit({}),
    policy: POLICY,
  });

  assert.match(result.problems.join("\n"), /marked as bundled/);
});

test("relevantChanges judges a file renamed into package-lock.json as a new lockfile", () => {
  const [change] = relevantChanges(
    "R090\0apps/x/old-lock.json\0apps/x/package-lock.json\0",
  );

  assert.deepEqual(change, {
    status: "A",
    baseFile: null,
    file: "apps/x/package-lock.json",
  });
});

test("changedFields names a hash that changed while the version stayed", () => {
  assert.deepEqual(
    changedFields(
      registryEntry("a", "1.0.0"),
      registryEntry("a", "1.0.0", { integrity: OTHER_INTEGRITY }),
    ),
    ["integrity"],
  );
});

test("lockfileChanges counts a package newly marked as bundled as a change", () => {
  const base = lock({
    "node_modules/p": registryEntry("p", "1.0.0"),
    "node_modules/p/node_modules/a": registryEntry("a", "1.0.0"),
  });
  const head = lock({
    "node_modules/p": registryEntry("p", "1.0.0"),
    "node_modules/p/node_modules/a": registryEntry("a", "1.0.0", {
      inBundle: true,
    }),
  });

  assert.equal(lockfileChanges(base, head).changed.length, 1);
});

test("lockfileSection names the changed fields of each altered entry", () => {
  const changes = lockfileChanges(
    lock({ "node_modules/a": registryEntry("a", "1.0.0") }),
    lock({
      "node_modules/a": registryEntry("a", "1.0.0", {
        integrity: OTHER_INTEGRITY,
      }),
    }),
  );
  const section = lockfileSection("package-lock.json", {
    changes,
    ignored: [],
    reported: [],
    baseline: [],
    problems: [],
  });

  assert.match(
    section,
    /\| changed \| `node_modules\/a` \| 1\.0\.0 \| 1\.0\.0 \| integrity \|/,
  );
});

test("hasSha512 wants a full sha512 digest, not just the prefix", () => {
  assert.equal(hasSha512(INTEGRITY), true);
  assert.equal(hasSha512(`sha1-abc ${INTEGRITY}`), true);
  assert.equal(hasSha512("sha512-"), false);
  assert.equal(hasSha512("sha512-aaaa"), false);
});

test("newInstallScripts flags an existing entry that starts running a script although another copy of its name already did", () => {
  const base = lock({
    "node_modules/a": registryEntry("a", "2.0.0", { hasInstallScript: true }),
    "node_modules/x/node_modules/a": registryEntry("a", "1.0.0"),
  });
  const head = lock({
    "node_modules/a": registryEntry("a", "2.0.0", { hasInstallScript: true }),
    "node_modules/x/node_modules/a": registryEntry("a", "1.0.1", {
      hasInstallScript: true,
    }),
  });

  assert.deepEqual(
    newInstallScripts(lockfileChanges(base, head), base, POLICY).map(
      (item) => item.path,
    ),
    ["node_modules/x/node_modules/a"],
  );
});

test("sourceProblem still checks the source of a bundled entry that names one", () => {
  assert.match(
    sourceProblem(
      { inBundle: true, resolved: "https://evil.example/a.tgz" },
      POLICY,
    ),
    /resolved outside/,
  );
});

test("policyProblems wants the registry to end in a slash, so a longer host name cannot match it", () => {
  assert.equal(
    policyProblems({ ...POLICY, registry: "https://registry.npmjs.org" })
      .length,
    1,
  );
});

test("parseAuditOutput throws on a report whose vulnerabilities map is null or a list", () => {
  assert.throws(
    () => parseAuditOutput('{"auditReportVersion":2,"vulnerabilities":null}'),
    /no vulnerabilities map/,
  );
  assert.throws(
    () => parseAuditOutput('{"auditReportVersion":2,"vulnerabilities":[]}'),
    /no vulnerabilities map/,
  );
});

test("newInstallScripts judges an alias that now points at another package by the new package's name", () => {
  const base = lock({
    "node_modules/alias": registryEntry("old", "1.0.0", {
      name: "old",
      hasInstallScript: true,
    }),
  });
  const head = lock({
    "node_modules/alias": registryEntry("other", "1.0.0", {
      name: "other",
      hasInstallScript: true,
    }),
  });

  assert.deepEqual(
    newInstallScripts(lockfileChanges(base, head), base, POLICY).map(
      (item) => item.name,
    ),
    ["other"],
  );
});

test("symlinkedFiles finds a lockfile git tracks as a symbolic link", () => {
  const stage = [
    "100644 aaaa 0\tpackage-lock.json",
    "120000 bbbb 0\tapps/x/package-lock.json",
    "120000 cccc 0\tdocs/link.md",
    "120000 dddd 0\tapps/a\tb/package-lock.json",
    "",
  ].join("\0");

  assert.deepEqual(symlinkedFiles(stage), [
    "apps/x/package-lock.json",
    "apps/a\tb/package-lock.json",
  ]);
});

const GATE = resolve("scripts/ci/dependency-gate.mjs");

/** A throwaway git repository with this repository's policy file, and a way to run commands and the gate in it. */
function gateRepo() {
  const dir = mkdtempSync(join(tmpdir(), "dependency-gate-test-"));
  const { GITHUB_STEP_SUMMARY: _summary, ...env } = process.env;
  const run = (command, args, extraEnv = {}) =>
    spawnSync(command, args, {
      cwd: dir,
      encoding: "utf8",
      env: { ...env, ...extraEnv },
    });
  const commit = (message) => {
    run("git", ["add", "-A"]);
    run("git", [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      message,
    ]);

    return run("git", ["rev-parse", "HEAD"]).stdout.trim();
  };

  mkdirSync(join(dir, ".github"));
  writeFileSync(
    join(dir, ".github/dependency-policy.json"),
    readFileSync(".github/dependency-policy.json"),
  );
  run("git", ["init", "-q"]);

  return {
    dir,
    run,
    commit,
    gate: (base, extraEnv) => run("node", [GATE, base], extraEnv),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("the gate fails a change that adds an .npmrc", () => {
  const repo = gateRepo();

  try {
    const base = repo.commit("base");

    writeFileSync(
      join(repo.dir, ".npmrc"),
      "registry=https://registry.example/\n",
    );
    repo.run("git", ["add", ".npmrc"]);

    const result = repo.gate(base);

    assert.equal(result.status, 1);
    assert.match(result.stdout, /\.npmrc is not used in this repository/);
  } finally {
    repo.remove();
  }
});

test("the gate passes a change that deletes a watched file and says it was deleted", () => {
  const repo = gateRepo();

  try {
    writeFileSync(join(repo.dir, "yarn.lock"), "# yarn lockfile v1\n");

    const base = repo.commit("base");

    repo.run("git", ["rm", "-q", "yarn.lock"]);

    const result = repo.gate(base);

    assert.equal(result.status, 0);
    assert.match(result.stdout, /`yarn\.lock`\n\nDeleted by this change\./);
  } finally {
    repo.remove();
  }
});

test("the audit runs in a directory of its own, without npm_config_* variables from the environment", () => {
  const repo = gateRepo();
  const bin = join(repo.dir, "bin");
  const log = join(repo.dir, "npm-seen.log");

  try {
    mkdirSync(bin);
    writeFileSync(
      join(bin, "npm"),
      `#!/bin/sh\n{ echo "CWD_IS=$(pwd -P)"; env; } >> "${log}"\necho '{"auditReportVersion":2,"vulnerabilities":{}}'\n`,
      { mode: 0o755 },
    );
    writeFileSync(join(repo.dir, "package.json"), "{}");
    writeFileSync(
      join(repo.dir, "package-lock.json"),
      JSON.stringify({ lockfileVersion: 3, packages: { "": {} } }),
    );

    const base = repo.commit("base");

    writeFileSync(
      join(repo.dir, "package-lock.json"),
      JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "x" } } }),
    );

    const result = repo.gate(base, {
      PATH: `${bin}:${process.env.PATH}`,
      npm_config_omit: "dev",
      NPM_CONFIG_REGISTRY: "https://registry.example/",
    });
    const seen = readFileSync(log, "utf8");
    const directories = seen.match(/^CWD_IS=.*$/gm);

    assert.equal(result.status, 0, result.stdout);
    assert.equal(directories.length, 2, "the base and the head are audited");
    assert.doesNotMatch(seen, /^npm_config_omit=/im);
    assert.doesNotMatch(seen, /^npm_config_registry=/im);
    assert.match(seen, /^npm_config_userconfig=.*\.empty-npmrc\.user$/m);
    assert.match(seen, /^npm_config_globalconfig=.*\.empty-npmrc\.global$/m);
    assert.ok(
      directories.every((line) => !line.includes(realpathSync(repo.dir))),
      seen,
    );
  } finally {
    repo.remove();
  }
});

test("the committed policy approves every install script the documentation site's lockfile brings, which is fsevents alone", () => {
  const { installScripts } = JSON.parse(
    readFileSync(".github/dependency-policy.json", "utf8"),
  );
  const { packages } = JSON.parse(
    readFileSync("website/package-lock.json", "utf8"),
  );
  const withScript = Object.entries(packages)
    .filter(([, entry]) => entry.hasInstallScript)
    .map(([path]) => path.replace(/^.*node_modules\//, ""));

  assert.deepEqual(
    [withScript, withScript.filter((name) => !installScripts.includes(name))],
    [["fsevents"], []],
  );
});
