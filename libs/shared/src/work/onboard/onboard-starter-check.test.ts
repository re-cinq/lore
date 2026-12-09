import { describe, expect, it } from "vitest";
import {
  checkOnboardStarter,
  type OnboardStarterDeps,
} from "./onboard-starter-check.js";

const RUN = { repo: "acme/app", runId: "run-1" };

function depsWith(over: Partial<OnboardStarterDeps> = {}): OnboardStarterDeps {
  return {
    runStart: () =>
      Promise.resolve({
        startKind: "person",
        actorGithubId: 1004,
        githubRepoId: 9001,
      }),
    githubRepo: () => Promise.resolve({ id: 9001, fullName: "acme/app" }),
    installationProblem: () => Promise.resolve(null),
    permissionOf: () => Promise.resolve("write"),
    ...over,
  };
}

describe("the check an onboard station makes before it writes to GitHub as the App", () => {
  it("passes a run whose person still has write, naming the starter and the repository id", async () => {
    expect(await checkOnboardStarter(depsWith(), RUN)).toEqual({
      ok: true,
      startedBy: "person:1004",
      githubRepoId: 9001,
      githubRepo: "acme/app",
    });
  });

  it("answers acme/renamed-app, the name GitHub now gives the repository of a run started for acme/app, and reads the installation and the starter's permission on that name", async () => {
    const asked: string[] = [];
    const check = await checkOnboardStarter(
      depsWith({
        githubRepo: () =>
          Promise.resolve({ id: 9001, fullName: "acme/renamed-app" }),
        installationProblem: (repo) => {
          asked.push(`installation of ${repo}`);

          return Promise.resolve(null);
        },
        permissionOf: (repo) => {
          asked.push(`permission on ${repo}`);

          return Promise.resolve("write");
        },
      }),
      RUN,
    );

    expect({ check, asked }).toEqual({
      check: {
        ok: true,
        startedBy: "person:1004",
        githubRepoId: 9001,
        githubRepo: "acme/renamed-app",
      },
      asked: [
        "installation of acme/renamed-app",
        "permission on acme/renamed-app",
      ],
    });
  });

  it("asks GitHub for the permission of the starter's numeric id on the run's repository", async () => {
    const asked: unknown[] = [];

    await checkOnboardStarter(
      depsWith({
        permissionOf: (repo, userId) => {
          asked.push([repo, userId]);

          return Promise.resolve("admin");
        },
      }),
      RUN,
    );

    expect(asked).toEqual([["acme/app", 1004]]);
  });

  it("refuses a run whose starter has read, triage or no access left on acme/app", async () => {
    const outcomes = [];

    for (const level of ["read", "triage", "none"]) {
      outcomes.push(
        await checkOnboardStarter(
          depsWith({ permissionOf: () => Promise.resolve(level) }),
          RUN,
        ),
      );
    }

    expect(outcomes).toEqual(
      ["read", "triage", "none"].map((level) => ({
        ok: false,
        reason: `the person who started this onboarding (GitHub id 1004) no longer has write on acme/app: GitHub answers ${level}`,
      })),
    );
  });

  it("refuses a run when acme/app now resolves to another GitHub id than the one the onboarding was queued for", async () => {
    expect(
      await checkOnboardStarter(
        depsWith({
          githubRepo: () => Promise.resolve({ id: 7777, fullName: "acme/app" }),
        }),
        RUN,
      ),
    ).toEqual({
      ok: false,
      reason:
        "acme/app now names GitHub repository 7777, and this onboarding was queued for repository 9001",
    });
  });

  it("passes a run started for acme/app, the name its row still holds, when GitHub now answers that repository under a new name with the id the run was started for", async () => {
    expect(
      await checkOnboardStarter(
        depsWith({
          githubRepo: () =>
            Promise.resolve({ id: 9001, fullName: "acme/renamed-app" }),
        }),
        RUN,
      ),
    ).toEqual({
      ok: true,
      startedBy: "person:1004",
      githubRepoId: 9001,
      githubRepo: "acme/renamed-app",
    });
  });

  it("refuses a run started for acme/app when that name now belongs to another repository, whatever GitHub calls it", async () => {
    const check = await checkOnboardStarter(
      depsWith({
        githubRepo: () => Promise.resolve({ id: 4242, fullName: "acme/app" }),
      }),
      RUN,
    );

    expect(check).toEqual({
      ok: false,
      reason:
        "acme/app now names GitHub repository 4242, and this onboarding was queued for repository 9001",
    });
  });

  it("refuses a run when the App's installation is not active or does not hold acme/app, and asks for no permission", async () => {
    let asked = 0;
    const check = await checkOnboardStarter(
      depsWith({
        installationProblem: () =>
          Promise.resolve("the GitHub App installation of acme is suspended"),
        permissionOf: () => {
          asked += 1;

          return Promise.resolve("admin");
        },
      }),
      RUN,
    );

    expect({ check, asked }).toEqual({
      check: {
        ok: false,
        reason: "the GitHub App installation of acme is suspended",
      },
      asked: 0,
    });
  });

  it("passes a run started with a token with no person check, after the repository and installation checks", async () => {
    let asked = 0;
    const check = await checkOnboardStarter(
      depsWith({
        runStart: () =>
          Promise.resolve({
            startKind: "schedule",
            actorGithubId: null,
            githubRepoId: 9001,
          }),
        permissionOf: () => {
          asked += 1;

          return Promise.resolve("none");
        },
      }),
      RUN,
    );

    expect({ check, asked }).toEqual({
      check: {
        ok: true,
        startedBy: "schedule",
        githubRepoId: 9001,
        githubRepo: "acme/app",
      },
      asked: 0,
    });
  });

  it("still refuses a run started with a token when the repository's name resolves to another id", async () => {
    const check = await checkOnboardStarter(
      depsWith({
        runStart: () =>
          Promise.resolve({
            startKind: "schedule",
            actorGithubId: null,
            githubRepoId: 9001,
          }),
        githubRepo: () => Promise.resolve({ id: 5, fullName: "acme/app" }),
      }),
      RUN,
    );

    expect(check.ok).toBe(false);
  });

  it("refuses a run whose start was never recorded", async () => {
    expect(
      await checkOnboardStarter(
        depsWith({ runStart: () => Promise.resolve(null) }),
        RUN,
      ),
    ).toEqual({
      ok: false,
      reason: "no start is recorded for run run-1, so nobody answers for it",
    });
  });

  it("refuses a run started by an event with no author", async () => {
    expect(
      await checkOnboardStarter(
        depsWith({
          runStart: () =>
            Promise.resolve({
              startKind: "event",
              actorGithubId: null,
              githubRepoId: 9001,
            }),
        }),
        RUN,
      ),
    ).toEqual({
      ok: false,
      reason: "run run-1 names no person whose access to acme/app can be read",
    });
  });

  it("refuses a run, with what failed, when GitHub cannot be read", async () => {
    expect(
      await checkOnboardStarter(
        depsWith({
          githubRepo: () => Promise.reject(new Error("GitHub answered 502")),
        }),
        RUN,
      ),
    ).toEqual({
      ok: false,
      reason:
        "the starter's access to acme/app could not be checked: GitHub answered 502",
    });
  });
});
