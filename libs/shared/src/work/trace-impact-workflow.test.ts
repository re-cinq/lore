import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import {
  TRACE_IMPACT_WORKFLOW_PATH,
  TRACE_IMPACT_WORKFLOW_VERSION,
  TRACE_IMPACT_WORKFLOW_CONTENT,
  traceImpactWorkflowStatus,
  parseTraceImpactWorkflowVersion,
} from "./trace-impact-workflow.js";

describe("TRACE_IMPACT_WORKFLOW_CONTENT", () => {
  it("targets the workflows path", () => {
    expect(TRACE_IMPACT_WORKFLOW_PATH).toBe(
      ".github/workflows/lore-trace-impact.yml",
    );
  });

  it("carries the current version marker on the first line", () => {
    expect(
      TRACE_IMPACT_WORKFLOW_CONTENT.startsWith(
        `# lore-trace-impact-version: ${TRACE_IMPACT_WORKFLOW_VERSION}\n`,
      ),
    ).toBe(true);
  });

  it("triggers on pull_request", () => {
    expect(TRACE_IMPACT_WORKFLOW_CONTENT).toContain("pull_request:");
  });

  it("posts the diff to the impact endpoint with the same secret/var wiring as ingest", () => {
    expect(TRACE_IMPACT_WORKFLOW_CONTENT).toContain(
      "/api/repos/${{ github.repository }}/impact",
    );
    expect(TRACE_IMPACT_WORKFLOW_CONTENT).toContain(
      "LORE_INGEST_URL: ${{ secrets.LORE_INGEST_URL || vars.LORE_INGEST_URL || vars.LORE_API_URL }}",
    );
  });

  it("renders an advisory neutral check (never blocks)", () => {
    expect(TRACE_IMPACT_WORKFLOW_CONTENT).toContain("conclusion: 'neutral'");
  });

  it("grants the permissions needed to post checks and PR comments", () => {
    expect(TRACE_IMPACT_WORKFLOW_CONTENT).toContain("checks: write");
    expect(TRACE_IMPACT_WORKFLOW_CONTENT).toContain("pull-requests: write");
  });
});

describe("parseTraceImpactWorkflowVersion", () => {
  it("reads the version from the marker line", () => {
    expect(
      parseTraceImpactWorkflowVersion(
        "# lore-trace-impact-version: 3\nname: x",
      ),
    ).toBe(3);
  });

  it("returns null when no marker is present", () => {
    expect(
      parseTraceImpactWorkflowVersion(
        "name: Lore Spec Impact\non: pull_request",
      ),
    ).toBeNull();
  });
});

describe("traceImpactWorkflowStatus", () => {
  it("returns missing when the file is absent", () => {
    expect(traceImpactWorkflowStatus(null)).toBe("missing");
  });

  it("returns stale when the marker version is older than current", () => {
    expect(
      traceImpactWorkflowStatus(
        `# lore-trace-impact-version: ${TRACE_IMPACT_WORKFLOW_VERSION - 1}\n`,
      ),
    ).toBe("stale");
  });

  it("returns aligned for the canonical content", () => {
    expect(traceImpactWorkflowStatus(TRACE_IMPACT_WORKFLOW_CONTENT)).toBe(
      "aligned",
    );
  });
});

interface WorkflowStep {
  name?: string;
  run?: string;
}

interface AlignedFile {
  path: string;
  aligned: boolean;
}

const changedRangesScript = (): string => {
  const workflow = parseYaml(TRACE_IMPACT_WORKFLOW_CONTENT) as {
    jobs: Record<string, { steps: WorkflowStep[] }>;
  };
  const step = Object.values(workflow.jobs)
    .flatMap((job) => job.steps)
    .find((candidate) => candidate.name === "Compute changed ranges");

  return step?.run ?? "";
};

const gitFailingOnlyLsTree = (realGit: string) => `#!/usr/bin/env bash
if [ "$1" = "ls-tree" ]; then echo "fatal: simulated ls-tree failure" >&2; exit 128; fi
exec "${realGit}" "$@"
`;

const alignedFilesOf = (options: { lsTreeFails: boolean }): AlignedFile[] => {
  const repoDir = mkdtempSync(join(tmpdir(), "lore-impact-repo-"));
  const git = (...args: string[]) =>
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: repoDir,
      encoding: "utf8",
    }).stdout.trim();

  git("init", "-q");
  mkdirSync(join(repoDir, "src"));
  writeFileSync(join(repoDir, "src", "a.ts"), "one\n");
  git("add", ".");
  git("commit", "-q", "-m", "first");
  const graphCommit = git("rev-parse", "HEAD");

  writeFileSync(join(repoDir, "src", "a.ts"), "one\ntwo\n");
  git("commit", "-q", "-am", "second");
  const headCommit = git("rev-parse", "HEAD");
  const binDir = mkdtempSync(join(tmpdir(), "lore-impact-bin-"));

  if (options.lsTreeFails) {
    const realGit = spawnSync("bash", ["-c", "command -v git"], {
      encoding: "utf8",
    }).stdout.trim();

    writeFileSync(join(binDir, "git"), gitFailingOnlyLsTree(realGit));
    chmodSync(join(binDir, "git"), 0o755);
  }
  const stepResult = spawnSync("bash", ["-e", "-c", changedRangesScript()], {
    cwd: repoDir,
    encoding: "utf8",
    env: {
      HOME: repoDir,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      BASE_SHA: graphCommit,
      HEAD_SHA: headCommit,
      GRAPH_COMMIT: graphCommit,
    },
  });

  expect(stepResult.status).toBe(0);
  const { files } = JSON.parse(
    readFileSync(join(repoDir, "impact-diff.json"), "utf8"),
  ) as { files: AlignedFile[] };

  return files.map(({ path, aligned }) => ({ path, aligned }));
};

describe("the impact job's changed-ranges step", () => {
  it("marks src/a.ts aligned when its blob is the same at the graph baseline and the merge base", () => {
    expect(alignedFilesOf({ lsTreeFails: false })).toEqual([
      { path: "src/a.ts", aligned: true },
    ]);
  });

  it("marks src/a.ts not aligned when git ls-tree fails at both revisions", () => {
    expect(alignedFilesOf({ lsTreeFails: true })).toEqual([
      { path: "src/a.ts", aligned: false },
    ]);
  });
});
