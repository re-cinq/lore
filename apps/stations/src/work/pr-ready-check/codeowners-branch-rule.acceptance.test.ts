import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ownedPaths,
  parseCodeowners,
  type CodeownersRow,
} from "@re-cinq/lore-shared/codeowners.js";
import { InMemoryAudit } from "@re-cinq/lore-shared/project/audit/audit-memory.js";
import { Audit } from "@re-cinq/lore-shared/project/audit/audit.js";
import { InMemoryPrBlockedReasons } from "@re-cinq/lore-shared/project/pr-blocked-reasons/pr-blocked-reasons-memory.js";
import type {
  CheckRun,
  Mergeability,
  PullRef,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { InMemoryCommentThread } from "../../blocked-reason/comment-thread-memory.js";
import {
  deriveBlockedReason,
  type PullState,
} from "../../blocked-reason/derivation.js";
import {
  runBlockedReason,
  type BlockedReasonDeps,
} from "../../blocked-reason/station.js";
import {
  decideMergeReady,
  type MergeReadyInput,
} from "./decide-merge-ready.js";

describe("Protected-branch rule and CODEOWNERS path boundaries", () => {
  it("enforces required checks and human code-owner approval beyond lore-reviewer on sensitive paths while recording who approved on merge", async () => {
    const awaitingLintCheck = deriveBlockedReason(
      protectedBranchState({
        checks: [greenCheck("build")],
        mergeableState: "clean",
        approvals: 1,
      }),
    );
    const routineWithBotApproval = deriveBlockedReason(
      protectedBranchState({ mergeableState: "clean", approvals: 1 }),
    );
    const sensitiveWithBotApproval = deriveBlockedReason(
      protectedBranchState({ mergeableState: "blocked", approvals: 1 }),
    );
    const sensitiveWithHumanApproval = deriveBlockedReason(
      protectedBranchState({ mergeableState: "clean", approvals: 2 }),
    );
    const mergedPayload = await auditMergedSensitivePull([
      "lore-reviewer[bot]",
      "alice",
    ]);

    expect({
      awaitingLintCheck,
      routineWithBotApproval,
      sensitiveWithBotApproval,
      sensitiveWithHumanApproval,
      mergedPayload,
    }).toEqual({
      awaitingLintCheck: { reason: "required_check_missing", detail: "lint" },
      routineWithBotApproval: null,
      sensitiveWithBotApproval: { reason: "needs_code_owner", detail: null },
      sensitiveWithHumanApproval: null,
      mergedPayload: {
        sensitivePaths: ["CODEOWNERS", "apps/stations/CLAUDE.md"],
        approvedBy: ["lore-reviewer[bot]", "alice"],
      },
    });
  });

  it("guards a path left out of CODEOWNERS only by Lore's review, and blocks routine PRs on needs_code_owner when a routine path is added to CODEOWNERS", () => {
    const omitted = codeownersWithout("**/GEMINI.md @re-cinq/engineering");
    const expanded = codeownersWith("/apps/lore-api/ @re-cinq/engineering");

    expect({
      leftOutOwned: ownedPaths(["apps/stations/GEMINI.md"], omitted),
      heldByReview: decideMergeReady(readyCheckInput("changes_requested")),
      readyAfterReview: decideMergeReady(readyCheckInput("approved")),
      leftOutBlocked: blockedWithBotApproval(
        ["apps/stations/GEMINI.md"],
        omitted,
      ),
      addedOwned: ownedPaths(["apps/lore-api/src/index.ts"], expanded),
      addedBlocked: blockedWithBotApproval(
        ["apps/lore-api/src/index.ts"],
        expanded,
      ),
    }).toEqual({
      leftOutOwned: [],
      heldByReview: { kind: "wait", reason: "review_changes_requested" },
      readyAfterReview: { kind: "ready" },
      leftOutBlocked: null,
      addedOwned: ["apps/lore-api/src/index.ts"],
      addedBlocked: { reason: "needs_code_owner", detail: null },
    });
  });
});

function blockedWithBotApproval(changedFiles: string[], rows: CodeownersRow[]) {
  const mergeableState: Mergeability["state"] =
    ownedPaths(changedFiles, rows).length > 0 ? "blocked" : "clean";

  return deriveBlockedReason(
    protectedBranchState({ mergeableState, approvals: 1 }),
  );
}

function codeownersWithout(removedRow: string): CodeownersRow[] {
  return parseCodeowners(readRepoCodeowners().replace(removedRow, ""));
}

function codeownersWith(extraRow: string): CodeownersRow[] {
  return parseCodeowners(
    [readRepoCodeowners(), extraRow].join(String.fromCharCode(10)),
  );
}

interface StateOverrides {
  checks?: CheckRun[];
  mergeableState: Mergeability["state"];
  approvals: number;
}

function protectedBranchState(overrides: StateOverrides): PullState {
  return {
    base: "main",
    mergeability: { mergeable: true, state: overrides.mergeableState },
    rule: {
      requiredApprovals: 1,
      codeOwnersReview: true,
      requiredChecks: ["build", "lint"],
    },
    checks: overrides.checks ?? [greenCheck("build"), greenCheck("lint")],
    ci: "success",
    approvals: overrides.approvals,
  };
}

function greenCheck(name: string): CheckRun {
  return { name, status: "completed", conclusion: "success" };
}

function readyCheckInput(review: MergeReadyInput["review"]): MergeReadyInput {
  return {
    mergeable: true,
    ci: "success",
    hasCiHistory: true,
    unresolvedThreads: 0,
    openReviewRuns: 0,
    review,
    ageHours: 1,
    minAgeHours: 0,
  };
}

function readRepoCodeowners(): string {
  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../..",
  );

  return readFileSync(path.join(repoRoot, "CODEOWNERS"), "utf8");
}

const REPO_NAME = "re-cinq/lore-security";
const LORE_LOGIN = "lore-agent[bot]";

async function auditMergedSensitivePull(reviewerLogins: string[]) {
  const recordedAudit = new InMemoryAudit();
  const codeownersText = readRepoCodeowners();
  const mergedPull: PullRef = {
    repo: REPO_NAME,
    number: 7,
    title: "Update instructions",
    branch: "lore/issue-7",
    state: "closed",
    labels: [],
    url: `https://github.com/${REPO_NAME}/pull/7`,
    author: LORE_LOGIN,
    headSha: "sha7",
    baseBranch: "main",
    mergedAt: "2026-10-15T09:00:00Z",
  };
  const stationDeps: BlockedReasonDeps = {
    appLogin: async () => LORE_LOGIN,
    reasons: new InMemoryPrBlockedReasons(),
    project: async (repo) => ({
      pulls: {
        get: async () => mergedPull,
        list: async () => [mergedPull],
        getMergeability: async () => ({ mergeable: true, state: "clean" }),
        getBranchRule: async () => ({
          requiredApprovals: 1,
          codeOwnersReview: true,
          requiredChecks: ["build", "lint"],
        }),
        listChecks: async () => [],
        ciConclusion: async () => "success",
        listReviews: async () =>
          reviewerLogins.map((login, index) => ({
            id: index + 1,
            state: "APPROVED",
            body: "",
            user: login,
            submitted_at: "2026-10-15T09:00:00Z",
          })),
        listFiles: async () => [
          "CODEOWNERS",
          "apps/stations/CLAUDE.md",
          "apps/lore-api/src/index.ts",
        ],
      },
      repo: {
        read: async (relativePath) =>
          relativePath === "CODEOWNERS" ? codeownersText : null,
      },
      issues: new InMemoryCommentThread(),
      audit: new Audit(repo, recordedAudit),
      taskIssue: async () => null,
      autoMergeOn: async () => true,
    }),
  };

  await runBlockedReason(
    {
      name: "github.pull_request.closed",
      params: { repo: REPO_NAME, pr_number: 7, merged: true },
    },
    stationDeps,
  );
  const payload = recordedAudit.entries[0]?.payload as {
    sensitivePaths: string[];
    approvedBy: string[];
  };

  return {
    sensitivePaths: payload.sensitivePaths,
    approvedBy: payload.approvedBy,
  };
}
