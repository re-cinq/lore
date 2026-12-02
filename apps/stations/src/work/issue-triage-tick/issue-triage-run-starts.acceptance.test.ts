import { describe, expect, it } from "vitest";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { recordedFloor } from "@re-cinq/lore-shared/floor/recorded-floor.js";
import {
  withRunStarts,
  type RunStartRow,
  type RunStartStore,
} from "@re-cinq/lore-shared/floor/run-starts.js";
import {
  issueTriageTick,
  type IssueTriageTickDeps,
} from "./issue-triage-tick.js";

const REPO = "acme/widgets";
const GITHUB_REPO_ID = 2002;

describe("Scheduled issue-triage runs record schedule (FR-215)", () => {
  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-215" })(
    "records start_kind schedule and a null actor when the cron tick starts an issue-triage run",
    async () => {
      const recorded = recordedFloor((request) => {
        if (request.path === "/assembly-lines/issue-triage/start") {
          return {
            run: {
              id: "run-tick-1",
              lineId: "issue-triage",
              lineHash: "h1",
              repo: `github.com/${REPO}`,
              subjectKey: "issue_number:1",
              startItems: {},
              outcome: null,
              reason: null,
              createdAt: "2026-11-26T10:00:00.000Z",
              finishedAt: null,
            },
            joined: false,
          };
        }

        return undefined;
      });
      const rows: RunStartRow[] = [];
      const store: RunStartStore = {
        githubRepoIdOf: async () => GITHUB_REPO_ID,
        record: async (row) => {
          rows.push(row);
        },
      };
      const floor = withRunStarts(recorded.floor, store);
      const deps: IssueTriageTickDeps = {
        repos: async () => [REPO],
        needsTriageIssues: async () => [
          {
            url: "https://github.com/acme/widgets/issues/1",
            number: 1,
            labels: ["triage: needs-triage"],
          },
        ],
        openRuns: async () => [],
        defaultBranch: async () => "main",
        cap: 3,
        runsOf: async (repo) => new FloorRuns(repo, floor),
      };

      await issueTriageTick({}, deps);

      expect(rows).toEqual([
        {
          runId: "run-tick-1",
          startKind: "schedule",
          actorGithubId: null,
          githubRepoId: GITHUB_REPO_ID,
        },
      ]);
    },
  );
});
