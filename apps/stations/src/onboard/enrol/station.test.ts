import { STARTER_PASSES } from "../starter-check.fixtures.js";
import { describe, expect, it } from "vitest";
import type { Tools } from "@re-cinq/floor-station";
import type { EnrolTarget } from "@re-cinq/lore-shared/onboard/enrol-repo.js";
import type { AuditLogEntry } from "@re-cinq/lore-shared/project/audit/audit-port.js";
import { enrolHandle, enrolThrough } from "./station.js";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";

const TOOLS: Tools = {
  read: () => Promise.resolve(Buffer.from("")),
  produce: () => Promise.resolve(),
  modelCall: () => Promise.resolve(),
  start: () => Promise.reject(new Error("unexpected start")),
  signal: new AbortController().signal,
};

const BRIEF = {
  visitId: "visit-enrol",
  ...runCoordinates,
  iteration: 1,
  needs: {
    target: "https://github.com/re-cinq/app@lore/onboard/app-1234abcd",
    task_id: "task-1",
  },
};

const RUN_NAMED = {
  run_id: "run-1",
  started_by: "person:1004",
  github_repo_id: 9001,
  first_onboarding: true,
};

const NONE_OF_FOUR = {
  webhook: false,
  ingest_url_variable: false,
  ci_auth_variable: false,
  ingest_token_secret: false,
};

const UNPREPARED = () => Promise.reject(new Error("unexpected preparation"));

interface PreparationFailure {
  needs: Record<string, string>;
  read: Tools["read"];
  prepare: () => Promise<never>;
  error: string;
}

const PREPARATION_FAILURES: PreparationFailure[] = [
  {
    needs: { credential: "blob" },
    read: () => Promise.reject(new Error("blob store unavailable")),
    prepare: UNPREPARED,
    error: "blob store unavailable",
  },
  {
    needs: { credential: "blob" },
    read: () => Promise.resolve(Buffer.from("  \n")),
    prepare: UNPREPARED,
    error: "the run's credential is blank",
  },
  {
    needs: {},
    read: () => Promise.resolve(Buffer.from("")),
    prepare: () => Promise.reject(new Error("no project for re-cinq/app")),
    error: "no project for re-cinq/app",
  },
];

describe("the onboard-enrol station", () => {
  it("enrols re-cinq/app on the branch the run was started on, for task task-1", async () => {
    const enrolled: EnrolTarget[] = [];
    const handle = enrolHandle({
      ...STARTER_PASSES,
      enrol: (target) => {
        enrolled.push(target);

        return Promise.resolve({ committed: [], attention: "" });
      },
    });

    await handle(BRIEF, TOOLS);

    expect(enrolled).toEqual([
      {
        repo: "re-cinq/app",
        githubRepo: "re-cinq/app",
        branch: "lore/onboard/app-1234abcd",
        taskId: "task-1",
        first: true,
        run: { runId: "run-1", startedBy: "person:1004", githubRepoId: 9001 },
      },
    ]);
  });

  it("produces the needs-attention section so the pull request can carry it", async () => {
    const handle = enrolHandle({
      ...STARTER_PASSES,
      enrol: () =>
        Promise.resolve({
          committed: [],
          attention: "## Needs attention\n\n- the secret could not be set",
        }),
    });

    expect(await handle(BRIEF, TOOLS)).toEqual({
      outcome: "success",
      produced: {
        attention: "## Needs attention\n\n- the secret could not be set",
      },
    });
  });

  it("reports failed with the error when enrolment throws", async () => {
    const handle = enrolHandle({
      ...STARTER_PASSES,
      enrol: () => Promise.reject(new Error("GitHub App not installed")),
    });

    expect(await handle(BRIEF, TOOLS)).toEqual({
      outcome: "failed",
      error: "GitHub App not installed",
    });
  });

  it("hands the carried onboarding credential to enrolment, and none when the run carries none", async () => {
    const credentials: Array<string | undefined> = [];
    const handle = enrolHandle({
      ...STARTER_PASSES,
      enrol: async (_target, credential) => {
        credentials.push(await credential());

        return { committed: [], attention: "" };
      },
    });
    const tools: Tools = {
      ...TOOLS,
      read: () => Promise.resolve(Buffer.from("person-token\n")),
    };

    await handle(
      { ...BRIEF, needs: { ...BRIEF.needs, credential: "blob" } },
      tools,
    );
    await handle(BRIEF, TOOLS);

    expect(credentials).toEqual(["person-token", undefined]);
  });

  it("reports failed and enrols nothing when the carried credential cannot be read", async () => {
    let enrolled = 0;
    const handle = enrolHandle({
      ...STARTER_PASSES,
      enrol: async (_target, credential) => {
        await credential();
        enrolled += 1;

        return { committed: [], attention: "" };
      },
    });
    const tools: Tools = {
      ...TOOLS,
      read: () => Promise.reject(new Error("blob store unavailable")),
    };

    const report = await handle(
      { ...BRIEF, needs: { ...BRIEF.needs, credential: "blob" } },
      tools,
    );

    expect({ outcome: report.outcome, enrolled }).toEqual({
      outcome: "failed",
      enrolled: 0,
    });
  });

  it("reports failed and enrols nothing as the App when the run carries a blank credential", async () => {
    let enrolled = 0;
    const handle = enrolHandle({
      ...STARTER_PASSES,
      enrol: async (_target, credential) => {
        await credential();
        enrolled += 1;

        return { committed: [], attention: "" };
      },
    });
    const tools: Tools = {
      ...TOOLS,
      read: () => Promise.resolve(Buffer.from("  \n")),
    };

    const report = await handle(
      { ...BRIEF, needs: { ...BRIEF.needs, credential: "blob" } },
      tools,
    );

    expect({ outcome: report.outcome, enrolled }).toEqual({
      outcome: "failed",
      enrolled: 0,
    });
  });

  it("writes onboard_enrol_started and onboard_enrol_finished with nothing tried, and reports failed, when the carried credential cannot be read, is blank, or the enrolment cannot be prepared after the starter check passed", async () => {
    const outcomes = [];

    for (const failure of PREPARATION_FAILURES) {
      const audited: AuditLogEntry[] = [];
      const handle = enrolHandle({
        ...STARTER_PASSES,
        enrol: enrolThrough({
          audit: (entry) => {
            audited.push(entry);

            return Promise.resolve();
          },
          prepare: failure.prepare,
        }),
      });
      const report = await handle(
        { ...BRIEF, needs: { ...BRIEF.needs, ...failure.needs } },
        { ...TOOLS, read: failure.read },
      );

      outcomes.push({
        report,
        rows: audited.map((entry) => [entry.event_type, entry.payload]),
      });
    }

    expect(outcomes).toEqual(
      PREPARATION_FAILURES.map((failure) => ({
        report: { outcome: "failed", error: failure.error },
        rows: [
          ["onboard_enrol_started", RUN_NAMED],
          [
            "onboard_enrol_finished",
            {
              ...RUN_NAMED,
              ci_auth_mode: null,
              tried: NONE_OF_FOUR,
              succeeded: NONE_OF_FOUR,
            },
          ],
        ],
      })),
    );
  });

  it("reads no credential and prepares nothing when the onboard_enrol_started row cannot be written", async () => {
    const reached: string[] = [];
    const handle = enrolHandle({
      ...STARTER_PASSES,
      enrol: enrolThrough({
        audit: () => Promise.reject(new Error("audit log unavailable")),
        prepare: () => {
          reached.push("prepare");

          return Promise.reject(new Error("unexpected"));
        },
      }),
    });
    const report = await handle(
      { ...BRIEF, needs: { ...BRIEF.needs, credential: "blob" } },
      {
        ...TOOLS,
        read: () => {
          reached.push("credential");

          return Promise.resolve(Buffer.from("person-token"));
        },
      },
    );

    expect({ report, reached }).toEqual({
      report: { outcome: "failed", error: "audit log unavailable" },
      reached: [],
    });
  });
});
