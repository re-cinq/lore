import { describe, expect, it } from "vitest";
import { repoEventHandlers, type RepoEventDeps } from "./repo-handlers.js";

describe("A triage label event hands its sender to the triage start (FR-210)", () => {
  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-210" })(
    "hands sender 456 of a triage label event to the triage start, and none when the event names no sender",
    async () => {
      const senders: Array<number | undefined> = [];
      const deps = {
        triageEnabled: async () => true,
        startIssueTriage: (
          _repo: string,
          _issue: number,
          _url: string,
          senderGithubId?: number,
        ) => {
          senders.push(senderGithubId);

          return Promise.resolve("run-1");
        },
      } as unknown as RepoEventDeps;
      const fire = repoEventHandlers(deps).get("github.issues.labeled")!;
      const params = {
        repo: "acme/widgets",
        label: "triage: needs-triage",
        issue: { number: 7, labels: ["triage: needs-triage"] },
      };

      await fire({ ...params, sender_github_id: 456 });
      await fire(params);

      expect(senders).toEqual([456, undefined]);
    },
  );
});
