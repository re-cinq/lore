import { describe, expect, it } from "vitest";
import { eventStart } from "@re-cinq/lore-shared/floor/floor-items.js";
import { recordedFloor } from "@re-cinq/lore-shared/floor/recorded-floor.js";
import {
  withRunStarts,
  type RunStartRow,
  type RunStartStore,
} from "@re-cinq/lore-shared/floor/run-starts.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { mapGitHubEvent } from "@re-cinq/lore-shared/project/events/github-map.js";
import { triageStart } from "../work/issue-triage-tick/issue-triage-tick.js";

const REPO = "acme/widgets";
const GITHUB_REPO_ID = 2002;

describe("Event-started issue-triage runs carry sender provenance (FR-215)", () => {
  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-215" })(
    "maps github.issues.labeled with sender_github_id when the GitHub event names a sender and omits it when absent",
    () => {
      const [withSender] = mapGitHubEvent(
        "issues",
        {
          action: "labeled",
          repository: { full_name: "acme/widgets" },
          label: { name: "triage: needs-triage" },
          issue: {
            number: 7,
            html_url: "https://github.com/acme/widgets/issues/7",
            labels: [{ name: "triage: needs-triage" }],
          },
          sender: { id: 456, login: "bob" },
        },
        "del-with-sender",
      );
      const [withoutSender] = mapGitHubEvent(
        "issues",
        {
          action: "labeled",
          repository: { full_name: "acme/widgets" },
          label: { name: "triage: needs-triage" },
          issue: {
            number: 8,
            html_url: "https://github.com/acme/widgets/issues/8",
            labels: [{ name: "triage: needs-triage" }],
          },
        },
        "del-no-sender",
      );

      expect({
        withSenderId: withSender?.params?.sender_github_id,
        withoutSenderId: withoutSender?.params?.sender_github_id,
      }).toEqual({
        withSenderId: 456,
        withoutSenderId: undefined,
      });
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-215" })(
    "records start_kind event with the sender's numeric id for a triage run an event started, and event with a null actor when the event names no sender",
    async () => {
      const runIds = ["run-event-1", "run-event-2"];
      const recorded = recordedFloor((request) => {
        if (request.path === "/assembly-lines/issue-triage/start") {
          return {
            run: {
              id: runIds.shift(),
              lineId: "issue-triage",
              lineHash: "h1",
              repo: `github.com/${REPO}`,
              subjectKey: "issue_number:7",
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
      const runs = new FloorRuns(REPO, withRunStarts(recorded.floor, store));
      const issue = {
        number: 7,
        url: "https://github.com/acme/widgets/issues/7",
      };

      await runs.start(
        "issue-triage",
        triageStart(REPO, issue, "main", eventStart(456)),
      );
      await runs.start(
        "issue-triage",
        triageStart(REPO, issue, "main", eventStart(undefined)),
      );

      expect(rows).toEqual([
        {
          runId: "run-event-1",
          startKind: "event",
          actorGithubId: 456,
          githubRepoId: GITHUB_REPO_ID,
        },
        {
          runId: "run-event-2",
          startKind: "event",
          actorGithubId: null,
          githubRepoId: GITHUB_REPO_ID,
        },
      ]);
    },
  );
});
