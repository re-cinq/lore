import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ownersOfPath,
  parseCodeowners,
  type CodeownersRow,
} from "@re-cinq/lore-shared/codeowners.js";
import {
  APPROVAL_BODY,
  approveAndMerge,
  NEEDS_CODE_OWNER,
  type Approver,
  type MergeProject,
} from "./approve-merge/approve-merge.js";

describe("CODEOWNERS merge guard with lore-reviewer", () => {
  it("arms and approves a routine Lore PR as lore-reviewer without asking anyone, while asking @re-cinq/engineering to approve a sensitive PR under the Code Owners branch rule", async () => {
    const rows = parseCodeowners(readRepoCodeowners());
    const routine = createMergeScene(rows, ["apps/lore-api/src/index.ts"]);
    const sensitive = createMergeScene(rows, ["apps/stations/CLAUDE.md"]);

    expect({
      routineStep: await approveAndMerge(
        routine.project,
        routine.loreReviewer,
        7,
      ),
      routineEvents: routine.events,
      sensitiveStep: await approveAndMerge(
        sensitive.project,
        sensitive.loreReviewer,
        8,
      ),
      sensitiveEvents: sensitive.events,
    }).toEqual({
      routineStep: { outcome: "success", state: "armed" },
      routineEvents: [
        "arm:PR_7:squash",
        "audit:auto_merge_armed",
        "approve:7:true",
        "audit:lore_reviewer_approved",
      ],
      sensitiveStep: { outcome: "success", state: "armed" },
      sensitiveEvents: [
        "arm:PR_8:squash",
        "audit:auto_merge_armed",
        "approve:8:true",
        "audit:lore_reviewer_approved",
        "ask:8:approve:apps/stations/CLAUDE.md:@re-cinq/engineering",
      ],
    });
  });

  it("merges a path left out of CODEOWNERS without asking a code owner, and stops unattended merging when a routine path is added to CODEOWNERS", async () => {
    const omitted = codeownersWithout("**/GEMINI.md @re-cinq/engineering");
    const expanded = codeownersWith("/apps/lore-api/ @re-cinq/engineering");
    const leftOut = createMergeScene(omitted, ["apps/stations/GEMINI.md"], 0);
    const addedProtected = createMergeScene(expanded, [
      "apps/lore-api/src/index.ts",
    ]);
    const addedDirect = createMergeScene(
      expanded,
      ["apps/lore-api/src/index.ts"],
      0,
    );

    await approveAndMerge(
      addedProtected.project,
      addedProtected.loreReviewer,
      8,
    );

    expect({
      leftOut: await approveAndMerge(leftOut.project, leftOut.loreReviewer, 7),
      leftOutEvents: leftOut.events,
      protectedAsk: addedProtected.events.at(-1),
      direct: await approveAndMerge(
        addedDirect.project,
        addedDirect.loreReviewer,
        9,
      ),
      directEvents: addedDirect.events,
    }).toEqual({
      leftOut: { outcome: "success", state: "merged" },
      leftOutEvents: [
        "approve:7:true",
        "merge:7:squash",
        "audit:auto_merge_merged",
      ],
      protectedAsk:
        "ask:8:approve:apps/lore-api/src/index.ts:@re-cinq/engineering",
      direct: { outcome: "failed", reason: NEEDS_CODE_OWNER },
      directEvents: [
        "ask:9:approve and merge:apps/lore-api/src/index.ts:@re-cinq/engineering",
      ],
    });
  });
});

function codeownersWithout(removedRow: string): CodeownersRow[] {
  return parseCodeowners(readRepoCodeowners().replace(removedRow, ""));
}

function codeownersWith(extraRow: string): CodeownersRow[] {
  return parseCodeowners(
    [readRepoCodeowners(), extraRow].join(String.fromCharCode(10)),
  );
}

function readRepoCodeowners(): string {
  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../..",
  );

  return readFileSync(path.join(repoRoot, "CODEOWNERS"), "utf8");
}

function createMergeScene(
  rows: CodeownersRow[],
  changedFiles: string[],
  requiredApprovals = 1,
) {
  const events: string[] = [];
  const project: MergeProject = {
    pulls: {
      get: async (prNumber) => ({
        state: "open",
        author: "lore-agent[bot]",
        nodeId: `PR_${prNumber}`,
        branch: `lore/issue-${prNumber}`,
        baseBranch: "main",
        autoMerge: false,
      }),
      getBranchRule: async () => ({
        requiredApprovals,
        codeOwnersReview: requiredApprovals > 0,
        classicProtectionReadable: true,
      }),
      enableAutoMerge: async (nodeId, method) => {
        events.push(`arm:${nodeId}:${method}`);
      },
      merge: async (prNumber, method) => {
        events.push(`merge:${prNumber}:${method}`);
      },
    },
    codeOwners: async () =>
      changedFiles
        .map((filePath) => ({
          path: filePath,
          owners: ownersOfPath(filePath, rows),
        }))
        .filter((entry) => entry.owners.length > 0),
    askCodeOwners: async (prNumber, owned, ask) => {
      const summary = owned
        .map((entry) => `${entry.path}:${entry.owners.join(",")}`)
        .join(";");

      events.push(`ask:${prNumber}:${ask}:${summary}`);
    },
    branchBehindBy: async () => 0,
    loopOn: async () => true,
    audit: {
      write: async (entry) => {
        events.push(`audit:${entry.event_type}`);
      },
    },
  };
  const loreReviewer: Approver = {
    approve: async (prNumber, body) => {
      events.push(`approve:${prNumber}:${body === APPROVAL_BODY}`);
    },
  };

  return { project, loreReviewer, events };
}
