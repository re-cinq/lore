#!/usr/bin/env node
// dependency-gate.mjs — the `dependency-review` pull request check (#1134).
// Compares every committed npm lockfile and go.sum between a base commit and the
// working tree. It fails when the change brings in a high or critical advisory
// that the base did not have, a package from outside the allowed sources, a
// package that loses or lacks its integrity hash, a new package with an install
// script, or npm configuration and lockfile kinds this repository does not use.
// What already sits on the base is reported, never failed: a pull request
// answers for what it changes. The rules are written down in
// docs/security/supply-chain-hardening.md; the knobs live in
// .github/dependency-policy.json. Usage: dependency-gate.mjs <base-commit>

import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, normalize } from "node:path";
import { pathToFileURL } from "node:url";

const SEVERITIES = ["info", "low", "moderate", "high", "critical"];
const POLICY_FILE = ".github/dependency-policy.json";
const NODE_MODULES = "node_modules/";
const NPM_LOCKFILE = "package-lock.json";
const GO_SUM = "go.sum";
const UNSUPPORTED_FILES = [
  ".npmrc",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
];
const AUDIT_TIMEOUT_MS = 120_000;

export function packageName(path, entry) {
  if (entry.name) {
    return entry.name;
  }

  return path.slice(path.lastIndexOf(NODE_MODULES) + NODE_MODULES.length);
}

function installedEntries(lock) {
  const entries = new Map();

  for (const [path, entry] of Object.entries(lock?.packages ?? {})) {
    if (path.includes(NODE_MODULES) && !entry.link) {
      entries.set(path, entry);
    }
  }

  return entries;
}

const COMPARED_FIELDS = [
  "version",
  "resolved",
  "integrity",
  "hasInstallScript",
  "inBundle",
];

/** The lockfile fields that differ between two entries at the same path. */
export function changedFields(before, after) {
  return COMPARED_FIELDS.filter((field) => before[field] !== after[field]);
}

function differs(before, after) {
  return changedFields(before, after).length > 0;
}

/** Lockfile entries the change adds, alters (version, source, hash, install script or bundling) or drops. */
export function lockfileChanges(baseLock, headLock) {
  const base = installedEntries(baseLock);
  const head = installedEntries(headLock);
  const added = [];
  const changed = [];
  const removed = [];

  for (const [path, entry] of head) {
    const before = base.get(path);
    const item = { path, name: packageName(path, entry), entry };

    if (!before) {
      added.push(item);
    } else if (differs(before, entry)) {
      changed.push({ ...item, before });
    }
  }

  for (const [path, entry] of base) {
    if (!head.has(path)) {
      removed.push({ path, name: packageName(path, entry), entry });
    }
  }

  return { added, changed, removed };
}

/** Why a lockfile can't be judged entry by entry, or null: npm 7+ lockfiles keep a `packages` map. */
export function lockfileFormatProblem(lock) {
  if ((lock.lockfileVersion ?? 1) < 2 || !lock.packages) {
    return `lockfile version ${lock.lockfileVersion ?? "?"} has no packages map; regenerate it with npm 9 or newer`;
  }

  return null;
}

function parsedUrl(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/**
 * A git source passes when it names a full commit, starts with an allowed
 * prefix, and reads the same once parsed: no `..`, escapes or case tricks
 * that would land npm on another owner than the prefix shows.
 */
export function gitSourceAllowed(resolved, policy) {
  const [url, commit, ...rest] = resolved.split("#");
  const parsed = parsedUrl(url.replace(/^git\+/, ""));
  const plain = parsed && `git+${parsed.href}` === url && !/%|\.\./.test(url);
  const fromAllowedOwner = policy.gitSources.some((prefix) =>
    url.startsWith(prefix),
  );

  return (
    rest.length === 0 &&
    /^[0-9a-f]{40}$/.test(commit ?? "") &&
    Boolean(plain) &&
    fromAllowedOwner
  );
}

/** The entry that ships a bundled package: the nearest package above it that is not bundled itself. */
export function bundlingParent(path, lock) {
  let current = path;

  while (current.lastIndexOf(`/${NODE_MODULES}`) > 0) {
    current = current.slice(0, current.lastIndexOf(`/${NODE_MODULES}`));

    const entry = lock.packages?.[current];

    if (!entry || entry.link) {
      return null;
    }

    if (!entry.inBundle) {
      return entry;
    }
  }

  return null;
}

/** True when an SRI string holds at least one well-formed sha512 digest (64 bytes, base64). */
export function hasSha512(integrity) {
  return String(integrity ?? "")
    .split(/\s+/)
    .some((token) => /^sha512-[A-Za-z0-9+/]{86}==$/.test(token));
}

/** Why a lockfile entry's source breaks the policy, or null when it does not. */
export function sourceProblem(entry, policy) {
  const resolved = entry.resolved ?? "";

  if (entry.inBundle && !resolved) {
    return null;
  }

  if (resolved.startsWith("git+")) {
    return gitSourceAllowed(resolved, policy)
      ? null
      : `git source not allowed or not pinned to a full commit: ${resolved}`;
  }

  if (resolved && !resolved.startsWith(policy.registry)) {
    return `resolved outside ${policy.registry}: ${resolved}`;
  }

  return null;
}

/**
 * Why an added or altered entry breaks the integrity rule, or null. An added
 * entry needs a sha512 hash; an altered one may not lose the hash it had, which
 * spares the few old entries npm wrote without one until they are regenerated.
 */
export function integrityProblem(item) {
  const hashed = (entry) => hasSha512(entry?.integrity);

  if (item.entry.inBundle || item.entry.resolved?.startsWith("git+")) {
    return null;
  }

  if (hashed(item.entry)) {
    return null;
  }

  if (item.before && !hashed(item.before)) {
    return null;
  }

  return "no sha512 integrity hash";
}

function namesWithInstallScripts(lock) {
  const names = new Set();

  for (const [path, entry] of installedEntries(lock)) {
    if (entry.hasInstallScript) {
      names.add(packageName(path, entry));
    }
  }

  return names;
}

/**
 * Entries that start running an install script, minus the policy's approved
 * names: an added package whose name ran none on the base, and an altered
 * entry that ran none before the change.
 */
export function newInstallScripts(changes, baseLock, policy) {
  const trusted = namesWithInstallScripts(baseLock);
  const renamed = changes.changed.filter(
    ({ path, name, before }) => packageName(path, before) !== name,
  );
  const addedNew = [...changes.added, ...renamed].filter(
    ({ name }) => !trusted.has(name),
  );
  const changedNew = changes.changed.filter(
    (item) => !renamed.includes(item) && !item.before.hasInstallScript,
  );

  return [...addedNew, ...changedNew].filter(
    ({ name, entry }) =>
      entry.hasInstallScript && !policy.installScripts.includes(name),
  );
}

/**
 * Git dependencies the change adds or moves to another commit, unless the policy approved that exact commit.
 * npm prepares a git dependency when it packs it and may run its `prepare` script then, even under
 * `--ignore-scripts`, and the lockfile records no `hasInstallScript` for it. So a new commit is read by a
 * person before it is installed, like a new install script; an approval names the commit, not the package,
 * so a later commit is read again.
 */
export function newGitCommits(changes, policy) {
  return [...changes.added, ...changes.changed].filter(({ entry, before }) => {
    const resolved = entry.resolved ?? "";

    return (
      resolved.startsWith("git+") &&
      before?.resolved !== resolved &&
      !policy.gitCommits.includes(resolved)
    );
  });
}

function advisoryId(via) {
  const fromUrl = (via.url ?? "").split("/").pop();

  return fromUrl || String(via.source);
}

/** One finding per advisory and vulnerable package, from an `npm audit --json` report. */
export function auditFindings(report) {
  const findings = [];

  for (const [name, vulnerability] of Object.entries(
    report.vulnerabilities ?? {},
  )) {
    const advisories = vulnerability.via.filter(
      (via) => typeof via === "object",
    );

    findings.push(
      ...advisories.map((via) => ({
        key: `${advisoryId(via)} ${via.name ?? name}`,
        id: advisoryId(via),
        name: via.name ?? name,
        severity: via.severity,
        title: via.title ?? "",
        nodes: vulnerability.nodes ?? [],
      })),
    );
  }

  return findings;
}

/** The report in `npm audit --json` output; throws on anything that is not one, so the gate never passes blind. */
export function parseAuditOutput(output) {
  let report;

  try {
    report = JSON.parse(output || "");
  } catch {
    throw new Error(
      `npm audit printed no JSON: ${String(output).slice(0, 200)}`,
    );
  }

  if (report.error || report.auditReportVersion !== 2) {
    throw new Error(
      `npm audit gave no report: ${JSON.stringify(report.error ?? report).slice(0, 500)}`,
    );
  }

  const map = report.vulnerabilities;

  if (map === null || typeof map !== "object" || Array.isArray(map)) {
    throw new Error("npm audit report has no vulnerabilities map");
  }

  return report;
}

function atLeast(severity, threshold) {
  return SEVERITIES.indexOf(severity) >= SEVERITIES.indexOf(threshold);
}

/** Head findings the base did not have: those that fail the check, those the policy ignores, and the rest. */
export function newFindings(baseFindings, headFindings, policy) {
  const known = new Set(baseFindings.map((finding) => finding.key));
  const ignoredIds = new Set(policy.ignoredAdvisories.map((entry) => entry.id));
  const fresh = headFindings.filter((finding) => !known.has(finding.key));
  const severe = fresh.filter((finding) =>
    atLeast(finding.severity, policy.failOnSeverity),
  );

  return {
    blocking: severe.filter((finding) => !ignoredIds.has(finding.id)),
    ignored: severe.filter((finding) => ignoredIds.has(finding.id)),
    reported: fresh.filter((finding) => !severe.includes(finding)),
  };
}

function isStringList(value) {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

/** Problems in the policy file itself; a broken policy fails the check rather than passing it. */
export function policyProblems(policy) {
  const problems = [];

  if (!SEVERITIES.includes(policy.failOnSeverity)) {
    problems.push(`failOnSeverity must be one of ${SEVERITIES.join(", ")}`);
  }

  if (
    typeof policy.registry !== "string" ||
    !policy.registry.startsWith("https://") ||
    !policy.registry.endsWith("/")
  ) {
    problems.push("registry must be an https URL ending in /");
  }

  for (const key of ["gitSources", "gitCommits", "installScripts"]) {
    if (!isStringList(policy[key])) {
      problems.push(`${key} must be a list of strings`);
    }
  }

  if (!Array.isArray(policy.ignoredAdvisories)) {
    problems.push("ignoredAdvisories must be a list");
  }

  for (const entry of policy.ignoredAdvisories ?? []) {
    if (!entry.id || !entry.reason) {
      problems.push(
        `ignoredAdvisories entry ${JSON.stringify(entry)} needs an id and a reason`,
      );
    }
  }

  return problems;
}

function sumLines(sum) {
  return new Set(
    (sum ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
}

/** go.sum lines (module, version, hash) a change adds and drops, go.mod hashes included. */
export function goSumChanges(baseSum, headSum) {
  const base = sumLines(baseSum);
  const head = sumLines(headSum);

  return {
    added: [...head].filter((line) => !base.has(line)),
    removed: [...base].filter((line) => !head.has(line)),
  };
}

/** Lockfile text is the pull request's own input: no line breaks, no table pipes. */
export function cell(text) {
  return String(text ?? "")
    .replace(/[\r\n]+/g, " ")
    .replaceAll("|", "\\|")
    .replaceAll("`", "'");
}

/** A workflow-command annotation whose data cannot end the command or start another. */
export function errorAnnotation(message) {
  const data = String(message)
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");

  return `::error::${data}`;
}

function versionOf(entry) {
  return cell(entry?.version ?? "?");
}

function changeLines(changes) {
  return [
    ...changes.added.map(
      (item) =>
        `| added | \`${cell(item.path)}\` | | ${versionOf(item.entry)} | |`,
    ),
    ...changes.changed.map(
      (item) =>
        `| changed | \`${cell(item.path)}\` | ${versionOf(item.before)} | ${versionOf(item.entry)} | ${changedFields(item.before, item.entry).join(", ")} |`,
    ),
    ...changes.removed.map(
      (item) =>
        `| removed | \`${cell(item.path)}\` | ${versionOf(item.entry)} | | |`,
    ),
  ];
}

function findingTable(findings) {
  return [
    "| Severity | Advisory | Package | Title |",
    "|---|---|---|---|",
    ...findings.map(
      (finding) =>
        `| ${cell(finding.severity)} | ${cell(finding.id)} | \`${cell(finding.name)}\` | ${cell(finding.title)} |`,
    ),
    "",
  ];
}

function details(summary, lines) {
  return [
    `<details><summary>${summary}</summary>`,
    "",
    ...lines,
    "",
    "</details>",
    "",
  ];
}

/** The job summary for one npm lockfile. */
export function lockfileSection(file, result) {
  const lines = [`### \`${cell(file)}\``, ""];

  if (result.note) {
    lines.push(result.note, "");
  }

  if (result.problems.length > 0) {
    lines.push(
      "**Fails the check:**",
      "",
      ...result.problems.map((problem) => `- ${cell(problem)}`),
      "",
    );
  }

  if (result.ignored.length > 0) {
    lines.push(
      "New advisories the policy ignores:",
      "",
      ...findingTable(result.ignored),
    );
  }

  if (result.reported.length > 0) {
    lines.push(
      "New advisories below the failing threshold:",
      "",
      ...findingTable(result.reported),
    );
  }

  lines.push(
    ...details(
      `Already on the base, not this change: ${result.baseline.length} finding(s) at or above the threshold`,
      findingTable(result.baseline),
    ),
    ...details(
      `Lockfile diff: ${result.changes.added.length} added, ${result.changes.changed.length} changed, ${result.changes.removed.length} removed`,
      [
        "| | Path | From | To | Changed |",
        "|---|---|---|---|---|",
        ...changeLines(result.changes),
      ],
    ),
  );

  return lines.join("\n");
}

function bundleProblems(touched, headLock) {
  return touched
    .filter((item) => item.entry.inBundle)
    .filter((item) => !bundlingParent(item.path, headLock))
    .map((item) => [
      item.path,
      "marked as bundled, but no package above it ships it",
    ]);
}

function entryProblems(changes, headLock, policy) {
  const touched = [...changes.added, ...changes.changed];
  const sourceProblems = touched
    .map((item) => [item.path, sourceProblem(item.entry, policy)])
    .filter(([, problem]) => problem);
  const integrityProblems = touched
    .map((item) => [item.path, integrityProblem(item)])
    .filter(([, problem]) => problem);

  return [
    ...sourceProblems,
    ...integrityProblems,
    ...bundleProblems(touched, headLock),
  ].map(([path, problem]) => `${path}: ${problem}`);
}

/** Everything one npm lockfile change breaks, given both lockfiles and both audit reports. */
export function judgeLockfile({
  baseLock,
  headLock,
  baseAudit,
  headAudit,
  policy,
}) {
  const changes = lockfileChanges(baseLock, headLock);
  const baseFindings = auditFindings(baseAudit);
  const { blocking, ignored, reported } = newFindings(
    baseFindings,
    auditFindings(headAudit),
    policy,
  );
  const scriptProblems = newInstallScripts(changes, baseLock, policy).map(
    (item) =>
      `${item.path}: new package with an install script (approve it in ${POLICY_FILE} installScripts)`,
  );
  const gitProblems = newGitCommits(changes, policy).map(
    (item) =>
      `${item.path}: git dependency at a new commit ${item.entry.resolved}; npm may run its prepare script when it packs it, even with --ignore-scripts (read its package.json scripts at that commit, then approve the URL in ${POLICY_FILE} gitCommits)`,
  );
  const advisoryProblems = blocking.map(
    (finding) =>
      `${finding.name}: new ${finding.severity} advisory ${finding.id} (${finding.title}), installed at ${finding.nodes.join(", ")}`,
  );

  return {
    changes,
    ignored,
    reported,
    baseline: baseFindings.filter((finding) =>
      atLeast(finding.severity, policy.failOnSeverity),
    ),
    problems: [
      ...advisoryProblems,
      ...entryProblems(changes, headLock, policy),
      ...scriptProblems,
      ...gitProblems,
    ],
  };
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 256e6 });
}

function verifiedCommit(base) {
  return git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]).trim();
}

function existsAt(commit, file) {
  try {
    git(["cat-file", "-e", `${commit}:${file}`]);

    return true;
  } catch {
    return false;
  }
}

/** A file's text at a commit, null when the commit does not have it; any other git error throws. */
function fileAt(commit, file) {
  if (!file || !existsAt(commit, file)) {
    return null;
  }

  return git(["show", `${commit}:${file}`]);
}

function sanitizedEnv(configFile) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.toLowerCase().startsWith("npm_config_"),
    ),
  );

  return {
    ...env,
    npm_config_userconfig: `${configFile}.user`,
    npm_config_globalconfig: `${configFile}.global`,
  };
}

/** `npm audit` on a lockfile and its package.json files alone, in a clean directory: no repository .npmrc reaches it. */
function npmAudit(lockText, readPackageJson, policy) {
  const project = mkdtempSync(join(tmpdir(), "dependency-gate-"));

  try {
    const lock = JSON.parse(lockText);
    const configFile = join(project, ".empty-npmrc");

    writeFileSync(`${configFile}.user`, "");
    writeFileSync(`${configFile}.global`, "");
    writeFileSync(join(project, NPM_LOCKFILE), lockText);

    for (const dir of Object.keys(lock.packages ?? {}).filter(
      (path) => !path.includes(NODE_MODULES),
    )) {
      const manifest = readPackageJson(dir);
      const target = normalize(join(project, dir, "package.json"));

      if (manifest !== null && target.startsWith(project)) {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, manifest);
      }
    }

    if (!existsSync(join(project, "package.json"))) {
      throw new Error("no package.json next to the lockfile");
    }

    return parseAuditOutput(runAudit(project, configFile, policy));
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}

function runAudit(project, configFile, policy) {
  const args = [
    "audit",
    "--package-lock-only",
    "--json",
    `--registry=${policy.registry}`,
  ];

  for (const kind of ["prod", "dev", "optional", "peer"]) {
    args.push(`--include=${kind}`);
  }

  try {
    return execFileSync("npm", args, {
      cwd: project,
      encoding: "utf8",
      maxBuffer: 256e6,
      timeout: AUDIT_TIMEOUT_MS,
      env: sanitizedEnv(configFile),
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    if (error.signal || !error.stdout) {
      throw new Error(
        `npm audit did not finish: ${error.signal ?? error.message}`,
      );
    }

    return error.stdout;
  }
}

function manifestReader(read, lockDir) {
  return (dir) =>
    read(dir.startsWith("..") ? null : join(lockDir, dir, "package.json"));
}

function headText(file) {
  return file && existsSync(file) ? readFileSync(file, "utf8") : null;
}

/** Judges one changed npm lockfile; `change` is { file, baseFile } from the diff against the base. */
function judgeNpmChange(change, base, policy) {
  const baseText = fileAt(base, change.baseFile);
  const headLock = JSON.parse(readFileSync(change.file, "utf8"));
  const formatProblem = lockfileFormatProblem(headLock);

  if (formatProblem) {
    return { ...emptyResult(), problems: [formatProblem] };
  }

  const headAudit = npmAudit(
    JSON.stringify(headLock),
    manifestReader(headText, dirname(change.file)),
    policy,
  );
  const baseAudit = baseText
    ? npmAudit(
        baseText,
        manifestReader((path) => fileAt(base, path), dirname(change.baseFile)),
        policy,
      )
    : { vulnerabilities: {} };
  const result = judgeLockfile({
    baseLock: baseText ? JSON.parse(baseText) : {},
    headLock,
    baseAudit,
    headAudit,
    policy,
  });

  return { ...result, note: arrivalNote(change, baseText) };
}

function arrivalNote(change, baseText) {
  if (!baseText) {
    return "New lockfile: everything in it is judged as brought in by this change.";
  }

  if (change.baseFile !== change.file) {
    return `Moved from \`${cell(change.baseFile)}\`; compared with that file on the base.`;
  }

  return null;
}

function emptyResult() {
  return {
    changes: { added: [], changed: [], removed: [] },
    ignored: [],
    reported: [],
    baseline: [],
    problems: [],
  };
}

function goSection(change, base) {
  const { added, removed } = goSumChanges(
    fileAt(base, change.baseFile),
    readFileSync(change.file, "utf8"),
  );

  return [
    `### \`${cell(change.file)}\``,
    "",
    "Go modules are pinned by go.sum hashes; review these lines by hand:",
    "",
    ...added.map((line) => `- added \`${cell(line)}\``),
    ...removed.map((line) => `- removed \`${cell(line)}\``),
    "",
  ].join("\n");
}

/** Watched files git tracks as symbolic links: npm would read a target the diff never shows. */
export function symlinkedFiles(lsFilesStage) {
  const watched = [NPM_LOCKFILE, GO_SUM, ...UNSUPPORTED_FILES];

  return lsFilesStage
    .split("\0")
    .filter((record) => record.startsWith("120000 "))
    .map((record) => record.slice(record.indexOf("\t") + 1))
    .filter((file) => watched.includes(basename(file)));
}

/** Parses `git diff --name-status -z -M` into { status, file, baseFile } for the files the gate cares about. */
export function relevantChanges(nameStatus) {
  const watched = [NPM_LOCKFILE, GO_SUM, ...UNSUPPORTED_FILES];
  const fields = nameStatus.split("\0").filter(Boolean);
  const changes = [];

  while (fields.length > 0) {
    const status = fields.shift()[0];
    const first = fields.shift();
    const second = "RC".includes(status) ? fields.shift() : first;
    const sameKind = basename(first) === basename(second);

    changes.push({
      status: sameKind ? status : "A",
      baseFile: status === "A" || !sameKind ? null : first,
      file: status === "D" ? null : second,
    });
  }

  return changes.filter((change) =>
    watched.includes(basename(change.file ?? change.baseFile)),
  );
}

function judgeChange(change, base, policy) {
  const name = basename(change.file ?? change.baseFile);

  if (change.status === "D") {
    return {
      section: `### \`${cell(change.baseFile)}\`\n\nDeleted by this change.\n`,
      problems: [],
    };
  }

  if (UNSUPPORTED_FILES.includes(name)) {
    const problem = `${change.file}: ${name} is not used in this repository; npm configuration and other lockfile kinds change only by an admin decision`;

    return {
      section: `### \`${cell(change.file)}\`\n\n- ${cell(problem)}\n`,
      problems: [problem],
    };
  }

  if (name === GO_SUM) {
    return { section: goSection(change, base), problems: [] };
  }

  const result = judgeNpmChange(change, base, policy);

  return {
    section: lockfileSection(change.file, result),
    problems: result.problems.map((problem) => `${change.file}: ${problem}`),
  };
}

function report(sections, problems) {
  const summary = [
    "## Dependency review",
    "",
    sections.length === 0
      ? "No lockfile or npm configuration changed: nothing to review."
      : `${sections.length} file(s) to review. Policy: docs/security/supply-chain-hardening.md.`,
    "",
    ...sections,
  ].join("\n");

  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  } else {
    console.log(summary);
  }

  for (const problem of problems) {
    console.log(errorAnnotation(problem));
  }

  console.log(
    problems.length > 0
      ? `[lore] dependency-review: ${problems.length} problem(s)`
      : "[lore] dependency-review: passed",
  );
}

function run(baseArg) {
  const base = verifiedCommit(baseArg);
  const policy = JSON.parse(readFileSync(POLICY_FILE, "utf8"));
  const invalid = policyProblems(policy);

  if (invalid.length > 0) {
    return {
      sections: [],
      problems: invalid.map((problem) => `${POLICY_FILE}: ${problem}`),
    };
  }

  const changes = relevantChanges(
    git(["diff", "--name-status", "-z", "-M", base]),
  );
  const judged = changes.map((change) => judgeChange(change, base, policy));
  const symlinks = symlinkedFiles(git(["ls-files", "-s", "-z"])).map(
    (file) =>
      `${file}: a lockfile or npm configuration may not be a symbolic link`,
  );

  return {
    sections: judged.map((result) => result.section),
    problems: [...symlinks, ...judged.flatMap((result) => result.problems)],
  };
}

function main(baseArg) {
  if (!baseArg) {
    console.log(errorAnnotation("usage: dependency-gate.mjs <base-commit>"));
    process.exit(1);
  }

  try {
    const { sections, problems } = run(baseArg);

    report(sections, problems);
    process.exit(problems.length > 0 ? 1 : 0);
  } catch (error) {
    console.log(
      errorAnnotation(
        `dependency-review could not finish, so it fails: ${error.message}`,
      ),
    );
    process.exit(1);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv[2]);
}
