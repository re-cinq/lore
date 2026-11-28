#!/usr/bin/env node
// Restarts the build of every service whose last change on main never deployed.
//
// The build workflows start on `paths:` filters. When a build on main fails
// (a registry 403, a flaky runner), its deploy is skipped, and the next
// commits that do not touch that service's paths never start its build again:
// the merged fix stays unshipped, indefinitely and silently (#1133). This
// compares, per service, the tag recorded in the cluster values file (the
// commit that service was last deployed from) with the last commit on main
// that touches the service's build paths. A service left behind gets its build
// workflow dispatched on main, once per change (a dispatched build that already
// contained the change and still did not deploy is left to a human), and an
// entry on its `deploy-failed` issue. A tag set by anything but a `deploy(...)`
// bump, such as a rollback revert, is a deliberate pin and is left alone.
// Run from a full-history checkout of main.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

export const VALUES_FILE = "deploy/clusters/internal-cluster.values.yaml";

// One row per build workflow whose deploy job bumps a tag in VALUES_FILE.
export const SERVICES = [
  {
    service: "lore-api",
    workflow: "build-lore-api.yml",
    tagPath: ["lore-api", "image", "tag"],
  },
  {
    service: "lore-stations",
    workflow: "build-stations.yml",
    tagPath: ["lore-stations", "image", "tag"],
  },
  {
    service: "lore-mcp-gateway",
    workflow: "build-mcp-server.yml",
    tagPath: ["lore-mcp-gateway", "image", "tag"],
  },
  {
    service: "lore-ui",
    workflow: "build-ui.yml",
    tagPath: ["lore-ui", "image", "tag"],
  },
  {
    service: "lore-agent",
    workflow: "build-agent-image.yml",
    tagPath: ["lore-api", "floor", "agentImage"],
    prefix: "ghcr.io/re-cinq/lore-agent:",
  },
];

const REPORT_SCRIPT = fileURLToPath(
  new URL("./report-deploy-failure.sh", import.meta.url),
);

function run(command, args) {
  return execFileSync(command, args, { encoding: "utf8" }).trim();
}

function succeeds(command, args) {
  try {
    execFileSync(command, args, { stdio: "ignore" });

    return true;
  } catch {
    return false;
  }
}

// build-ui.yml has no push filter (it diffs in the job), so its pull request
// filter names the same paths.
export function buildPaths(workflowFile) {
  const triggers = parse(readFileSync(workflowFile, "utf8")).on;

  return triggers.push?.paths ?? triggers.pull_request.paths;
}

function lastChange(paths) {
  const pathspecs = paths.map((path) => `:(glob)${path}`);

  return run("git", ["log", "-1", "--format=%H", "HEAD", "--", ...pathspecs]);
}

export function deployedTag(values, { tagPath, prefix = "" }) {
  const value = String(
    tagPath.reduce((node, key) => node?.[key], values) ?? "",
  );

  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

function mainRuns(workflow, extra = []) {
  const runs = JSON.parse(
    run("gh", [
      "run",
      "list",
      "--workflow",
      workflow,
      "--branch",
      "main",
      ...extra,
      "--limit",
      "10",
      "--json",
      "status,conclusion,event,headSha",
    ]),
  );

  // A fork's pull request from a branch named main lists under --branch main.
  return runs.filter((candidate) => candidate.event !== "pull_request");
}

// Why not to dispatch now: a build is already on its way, or a dispatched build
// that already contained the change ran and its own run reported the outcome.
// A dispatch that a newer run of its concurrency group replaced never ran.
export function holdReason({ latest, dispatches, containsChange }) {
  if (latest && latest.status !== "completed") {
    return `a build is ${latest.status}`;
  }

  const tried = dispatches.find(
    (dispatch) =>
      dispatch.conclusion !== "cancelled" && containsChange(dispatch.headSha),
  );

  return tried
    ? `a dispatched build of ${tried.headSha.slice(0, 7)}, which contains the change, already ended ${tried.conclusion}`
    : null;
}

function tagAt(ref, entry) {
  try {
    return deployedTag(
      parse(run("git", ["show", `${ref}:${VALUES_FILE}`])),
      entry,
    );
  } catch {
    return null;
  }
}

// The commit that set the service's current tag: a `deploy(...)` bump, or a
// person (a rollback revert, a hand edit) whose choice the catch-up respects.
export function tagSetter(entry, deployed) {
  const commits = run("git", [
    "log",
    "--format=%H%x09%s",
    "HEAD",
    "--",
    VALUES_FILE,
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"));

  for (const [sha, subject] of commits) {
    if (tagAt(`${sha}^`, entry) !== deployed) {
      return { sha, subject };
    }
  }

  return null;
}

function holdOrPin(entry, last, deployed) {
  const setter = tagSetter(entry, deployed);

  if (!setter) {
    return "cannot tell which commit set its tag";
  }

  if (!setter.subject.startsWith("deploy(")) {
    return `its tag was set by ${setter.sha.slice(0, 7)} "${setter.subject}", not by a build; treated as a deliberate pin`;
  }

  return holdReason({
    latest: mainRuns(entry.workflow)[0],
    dispatches: mainRuns(entry.workflow, ["--event", "workflow_dispatch"]),
    containsChange: (sha) =>
      succeeds("git", ["merge-base", "--is-ancestor", last, sha]),
  });
}

function catchUp(entry, values) {
  const last = lastChange(buildPaths(`.github/workflows/${entry.workflow}`));
  const deployed = deployedTag(values, entry);

  if (succeeds("git", ["merge-base", "--is-ancestor", last, deployed])) {
    console.log(
      `[lore] ${entry.service}: deployed ${deployed} contains its last change ${last.slice(0, 7)}`,
    );

    return;
  }

  const hold = holdOrPin(entry, last, deployed);

  if (hold) {
    console.log(
      `[lore] ${entry.service}: behind main (deployed ${deployed}, last change ${last.slice(0, 7)}); not restarting: ${hold}`,
    );

    return;
  }

  run("gh", ["workflow", "run", entry.workflow, "--ref", "main"]);
  console.log(
    `[lore] ${entry.service}: behind main; restarted ${entry.workflow} on main`,
  );
  execFileSync(
    "bash",
    [
      REPORT_SCRIPT,
      entry.service,
      last.slice(0, 7),
      `${deployed || "unknown"} (recorded on main)`,
      `the build for ${last.slice(0, 7)} never deployed (skipped or failed), so the hourly catch-up restarted ${entry.workflow} on main`,
    ],
    { stdio: "inherit" },
  );
}

// One service that cannot be checked or dispatched must not hide the others.
function main() {
  const values = parse(readFileSync(VALUES_FILE, "utf8"));
  const failed = [];

  for (const entry of SERVICES) {
    try {
      catchUp(entry, values);
    } catch (error) {
      console.error(
        `[lore] ${entry.service}: catch-up failed: ${error.message}`,
      );
      failed.push(entry.service);
    }
  }

  if (failed.length > 0) {
    console.error(`[lore] catch-up failed for: ${failed.join(", ")}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
