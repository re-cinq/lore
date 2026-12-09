import { describe, expect, it } from "vitest";
import type { Tools } from "@re-cinq/floor-station";
import { runCoordinates } from "../test-helpers/brief.fixtures.js";
import { afterStarterCheck, targetRepoOf } from "./starter-check.js";
import { RENAMED_ON_GITHUB } from "./starter-check.fixtures.js";

const TOOLS = {} as Tools;

const BRIEF = {
  visitId: "visit-1",
  ...runCoordinates,
  iteration: 1,
  needs: { target: "https://github.com/acme/app@lore/onboard/1234abcd" },
};

describe("an onboard station that writes as the App", () => {
  it("checks the run's starter on the run's repository, then runs", async () => {
    const checked: unknown[] = [];
    let ran = 0;
    const handle = afterStarterCheck(
      (run) => {
        checked.push(run);

        return Promise.resolve({
          ok: true,
          startedBy: "person:1004",
          githubRepoId: 9001,
          githubRepo: "acme/app",
        });
      },
      targetRepoOf,
      () => () => {
        ran += 1;

        return Promise.resolve({ outcome: "success" });
      },
    );

    expect({ report: await handle(BRIEF, TOOLS), checked, ran }).toEqual({
      report: { outcome: "success" },
      checked: [{ repo: "acme/app", runId: "run-1" }],
      ran: 1,
    });
  });

  it("hands the station acme/renamed-app, the name GitHub gives the repository now, for a run that still names it acme/app", async () => {
    const handed: string[] = [];
    const handle = afterStarterCheck(
      RENAMED_ON_GITHUB,
      targetRepoOf,
      (githubRepo) => () => {
        handed.push(githubRepo);

        return Promise.resolve({ outcome: "success" });
      },
    );

    await handle(BRIEF, TOOLS);

    expect(handed).toEqual(["acme/renamed-app"]);
  });

  it("fails with the check's reason and does not run when the starter no longer has write", async () => {
    let ran = 0;
    const handle = afterStarterCheck(
      () =>
        Promise.resolve({
          ok: false,
          reason:
            "the person who started this onboarding (GitHub id 1004) no longer has write on acme/app: GitHub answers read",
        }),
      targetRepoOf,
      () => () => {
        ran += 1;

        return Promise.resolve({ outcome: "success" });
      },
    );

    expect({ report: await handle(BRIEF, TOOLS), ran }).toEqual({
      report: {
        outcome: "failed",
        error:
          "the person who started this onboarding (GitHub id 1004) no longer has write on acme/app: GitHub answers read",
      },
      ran: 0,
    });
  });

  it("fails and does not run when the check itself throws", async () => {
    let ran = 0;
    const handle = afterStarterCheck(
      () => Promise.reject(new Error("database unreachable")),
      targetRepoOf,
      () => () => {
        ran += 1;

        return Promise.resolve({ outcome: "success" });
      },
    );

    expect({ report: await handle(BRIEF, TOOLS), ran }).toEqual({
      report: {
        outcome: "failed",
        error: "the run's starter could not be checked: database unreachable",
      },
      ran: 0,
    });
  });
});
