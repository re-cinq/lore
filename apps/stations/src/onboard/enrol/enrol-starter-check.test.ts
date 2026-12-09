import { describe, expect, it } from "vitest";
import type { Tools } from "@re-cinq/floor-station";
import type { EnrolTarget } from "@re-cinq/lore-shared/onboard/enrol-repo.js";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";
import {
  RENAMED_ON_GITHUB,
  STARTER_PASSES,
} from "../starter-check.fixtures.js";
import { enrolHandle } from "./station.js";

const TOOLS = {} as Tools;

const BRIEF = {
  visitId: "visit-enrol",
  ...runCoordinates,
  iteration: 1,
  needs: {
    target: "https://github.com/acme/app@lore/onboard/app-1234abcd",
    task_id: "task-1",
  },
};

const REFUSALS = [
  "the person who started this onboarding (GitHub id 1004) no longer has write on acme/app: GitHub answers read",
  "acme/app now names GitHub repository 7777, and this onboarding was queued for repository 9001",
  "the GitHub App installation that holds acme/app is suspended",
  "Lore's GitHub App is not installed on acme/app",
];

function enrolling() {
  const enrolled: EnrolTarget[] = [];
  const deps = {
    ...STARTER_PASSES,
    enrol: (target: EnrolTarget) => {
      enrolled.push(target);

      return Promise.resolve({ committed: [], attention: "" });
    },
  };

  return { deps, enrolled };
}

describe("the onboard-enrol station's check of the run's starter", () => {
  it("fails with the reason and enrols nothing when the starter lost write, the name resolves to another repository, or the installation is suspended or gone", async () => {
    const reports = [];
    const { deps, enrolled } = enrolling();

    for (const reason of REFUSALS) {
      const handle = enrolHandle({
        ...deps,
        check: () => Promise.resolve({ ok: false, reason }),
      });

      reports.push(await handle(BRIEF, TOOLS));
    }

    expect({ reports, enrolled }).toEqual({
      reports: REFUSALS.map((error) => ({ outcome: "failed", error })),
      enrolled: [],
    });
  });

  it("checks the starter of the brief's run on the repository the run was started on", async () => {
    const checked: unknown[] = [];
    const { deps } = enrolling();
    const handle = enrolHandle({
      ...deps,
      check: (run) => {
        checked.push(run);

        return STARTER_PASSES.check(run);
      },
    });

    await handle(BRIEF, TOOLS);

    expect(checked).toEqual([{ repo: "acme/app", runId: "run-1" }]);
  });

  it("hands the enrolment the run, its starter and the repository's GitHub id, and that this is a first onboarding", async () => {
    const { deps, enrolled } = enrolling();

    await enrolHandle(deps)(BRIEF, TOOLS);

    expect(enrolled).toEqual([
      {
        repo: "acme/app",
        githubRepo: "acme/app",
        branch: "lore/onboard/app-1234abcd",
        taskId: "task-1",
        first: true,
        run: { runId: "run-1", startedBy: "person:1004", githubRepoId: 9001 },
      },
    ]);
  });

  it("enrols a run that a token started with no person check, naming schedule as its starter", async () => {
    const { deps, enrolled } = enrolling();
    const handle = enrolHandle({
      ...deps,
      check: () =>
        Promise.resolve({
          ok: true,
          startedBy: "schedule",
          githubRepoId: 9001,
          githubRepo: "acme/app",
        }),
    });
    const report = await handle(BRIEF, TOOLS);

    expect({
      outcome: report.outcome,
      startedBy: enrolled.map((target) => target.run?.startedBy),
    }).toEqual({ outcome: "success", startedBy: ["schedule"] });
  });

  it("fails, so that no pull request is opened, when the enrolment of a first onboarding says the repository's CI could not reach Lore", async () => {
    const { deps } = enrolling();
    const handle = enrolHandle({
      ...deps,
      enrol: () =>
        Promise.resolve({
          committed: [],
          attention: "## Needs attention",
          blocked:
            "no pull request is opened for acme/app, because its CI could not reach Lore: the `LORE_INGEST_URL` variable was not set",
        }),
    });

    expect(await handle(BRIEF, TOOLS)).toEqual({
      outcome: "failed",
      error:
        "no pull request is opened for acme/app, because its CI could not reach Lore: the `LORE_INGEST_URL` variable was not set",
    });
  });

  it("fails and enrols nothing when the starter check cannot be made", async () => {
    const { deps, enrolled } = enrolling();
    const handle = enrolHandle({
      ...deps,
      check: () => Promise.reject(new Error("database unreachable")),
    });

    expect({ report: await handle(BRIEF, TOOLS), enrolled }).toEqual({
      report: { outcome: "failed", error: "database unreachable" },
      enrolled: [],
    });
  });

  it("enrols on acme/renamed-app, the name GitHub gives the repository now, and keeps acme/app, the name the run and the row hold, for the task and the audit rows", async () => {
    const { deps, enrolled } = enrolling();

    await enrolHandle({ ...deps, check: RENAMED_ON_GITHUB })(BRIEF, TOOLS);

    expect(
      enrolled.map((target) => ({
        repo: target.repo,
        githubRepo: target.githubRepo,
      })),
    ).toEqual([{ repo: "acme/app", githubRepo: "acme/renamed-app" }]);
  });

  it("enrols as the request decided: a first onboarding for first_onboarding true, an Update setup for false, without reading the row", async () => {
    const { deps, enrolled } = enrolling();

    for (const carried of ["true", "false"]) {
      await enrolHandle(deps)(
        { ...BRIEF, needs: { ...BRIEF.needs, first_onboarding: carried } },
        TOOLS,
      );
    }

    expect(enrolled.map((target) => target.first)).toEqual([true, false]);
  });

  it("enrols a run that carries no first_onboarding, or anything but true or false, as a first onboarding", async () => {
    const { deps, enrolled } = enrolling();

    await enrolHandle(deps)(BRIEF, TOOLS);
    await enrolHandle(deps)(
      { ...BRIEF, needs: { ...BRIEF.needs, first_onboarding: "yes" } },
      TOOLS,
    );

    expect(enrolled.map((target) => target.first)).toEqual([true, true]);
  });
});
