import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AuditLogEntry } from "../../outbound/project/audit/audit-port.js";
import {
  enrolRepo,
  type EnrolRepoDeps,
  type EnrolTarget,
} from "./enrol-repo.js";

const saved = process.env.LORE_INGEST_URL;

beforeEach(() => {
  process.env.LORE_INGEST_URL = "https://lore.example.test";
});

afterEach(() => {
  if (saved === undefined) {
    delete process.env.LORE_INGEST_URL;

    return;
  }
  process.env.LORE_INGEST_URL = saved;
});

const RUN = { runId: "run-1", startedBy: "person:1004", githubRepoId: 9001 };

const FIRST: EnrolTarget = {
  repo: "acme/app",
  branch: "lore/onboard/1234abcd",
  taskId: "task-1",
  first: true,
  run: RUN,
};

const UPDATE: EnrolTarget = { ...FIRST, first: false };

const ALL_FOUR = {
  webhook: true,
  ingest_url_variable: true,
  ci_auth_variable: true,
  ingest_token_secret: true,
};

const NONE_OF_FOUR = {
  webhook: false,
  ingest_url_variable: false,
  ci_auth_variable: false,
  ingest_token_secret: false,
};

interface SceneOptions {
  ciAuth?: "token" | "identity";
  failing?: string[];
  webhook?: { ok: boolean; reason?: string; routeMissing?: true };
}

function createScene(options: SceneOptions = {}) {
  const failing = new Set(options.failing ?? []);
  const events: string[] = [];
  const audited: AuditLogEntry[] = [];
  const step = (name: string): Promise<void> => {
    events.push(name);

    return failing.has(name)
      ? Promise.reject(new Error(`${name} refused`))
      : Promise.resolve();
  };
  const deps: EnrolRepoDeps = {
    repo: {
      read: () => Promise.resolve(null),
      defaultBranch: () => Promise.resolve("main"),
      commitFile: (_branch, path) => step(`commit:${path}`),
    },
    settings: {
      setRepoVariable: (name) => step(`variable:${name}`),
      setRepoSecret: (name) => step(`secret:${name}`),
    },
    ciKey: async () => {
      await step("mint");

      return {
        token: "repo-ci-key",
        ciAuth: options.ciAuth ?? "token",
        workflowMoved: false,
      };
    },
    issues: {
      createLabels: () => step("labels"),
      comment: () => step("comment"),
    },
    webhook: async () => {
      await step("webhook");

      return options.webhook ?? { ok: true };
    },
    audit: async (entry) => {
      await step(`audit:${entry.event_type}`);
      audited.push(entry);
    },
  };

  return { deps, events, audited };
}

const githubWrites = (events: string[]) =>
  events.filter(
    (event) =>
      !event.startsWith("audit:") && event !== "mint" && event !== "comment",
  );

describe("the enrolment of a repository's first onboarding", () => {
  it("writes onboard_enrol_started naming the starter, the repository's GitHub id, the task and the run before it writes anything to GitHub", async () => {
    const { deps, events, audited } = createScene();

    await enrolRepo(deps, FIRST);

    expect({ first: events[0], row: audited[0] }).toEqual({
      first: "audit:onboard_enrol_started",
      row: {
        event_type: "onboard_enrol_started",
        task_id: "task-1",
        repo: "acme/app",
        actor: "person:1004",
        payload: {
          run_id: "run-1",
          started_by: "person:1004",
          github_repo_id: 9001,
          first_onboarding: true,
        },
      },
    });
  });

  it("names schedule as the starter of a run no person started", async () => {
    const { deps, audited } = createScene();

    await enrolRepo(deps, {
      ...FIRST,
      run: { ...RUN, startedBy: "schedule" },
    });

    expect(audited.map((row) => row.actor)).toEqual(["schedule", "schedule"]);
  });

  it("changes nothing on GitHub and throws when the onboard_enrol_started row cannot be written", async () => {
    const { deps, events } = createScene({
      failing: ["audit:onboard_enrol_started"],
    });
    const outcome = await enrolRepo(deps, FIRST).catch((err: unknown) => err);

    expect({ outcome, events }).toEqual({
      outcome: new Error("audit:onboard_enrol_started refused"),
      events: ["audit:onboard_enrol_started"],
    });
  });

  it("writes onboard_enrol_finished with the webhook, the two variables and the secret it tried and which of them succeeded", async () => {
    const { deps, audited } = createScene({
      failing: ["secret:LORE_INGEST_TOKEN"],
    });

    await enrolRepo(deps, FIRST);

    expect(audited.at(-1)).toEqual({
      event_type: "onboard_enrol_finished",
      task_id: "task-1",
      repo: "acme/app",
      actor: "person:1004",
      payload: {
        run_id: "run-1",
        started_by: "person:1004",
        github_repo_id: 9001,
        first_onboarding: true,
        ci_auth_mode: "token",
        tried: {
          webhook: true,
          ingest_url_variable: true,
          ci_auth_variable: true,
          ingest_token_secret: true,
        },
        succeeded: {
          webhook: true,
          ingest_url_variable: true,
          ci_auth_variable: true,
          ingest_token_secret: false,
        },
      },
    });
  });

  it("writes onboard_enrol_finished with what was tried and set, and still fails with the comment's error, when the ticket comment is refused after the settings writes", async () => {
    const { deps, audited } = createScene({
      failing: ["secret:LORE_INGEST_TOKEN", "comment"],
    });
    const outcome = await enrolRepo(deps, { ...FIRST, issueNumber: 7 }).catch(
      (err: unknown) => (err as Error).message,
    );
    const finished = audited.find(
      (entry) => entry.event_type === "onboard_enrol_finished",
    );

    expect({ outcome, finished: finished?.payload }).toEqual({
      outcome: "comment refused",
      finished: expect.objectContaining({
        run_id: "run-1",
        tried: {
          webhook: true,
          ingest_url_variable: true,
          ci_auth_variable: true,
          ingest_token_secret: true,
        },
        succeeded: {
          webhook: true,
          ingest_url_variable: true,
          ci_auth_variable: true,
          ingest_token_secret: false,
        },
      }),
    });
  });

  it("writes onboard_enrol_finished saying the webhook, both variables and the secret were tried and set when every scaffold commit is refused after them, which enrolment reports as files that could not be committed", async () => {
    const { deps, audited } = createScene();
    const enrolment = await enrolRepo(
      {
        ...deps,
        repo: {
          ...deps.repo,
          commitFile: () => Promise.reject(new Error("commit refused")),
        },
      },
      FIRST,
    );
    const finished = audited.find(
      (entry) => entry.event_type === "onboard_enrol_finished",
    );

    expect({
      committed: enrolment.committed,
      reported: enrolment.attention.includes("commit refused"),
      finished: finished?.payload,
    }).toEqual({
      committed: [],
      reported: true,
      finished: expect.objectContaining({
        tried: ALL_FOUR,
        succeeded: ALL_FOUR,
      }),
    });
  });

  it("writes onboard_enrol_finished saying the webhook, both variables and the secret were tried and set when the scaffold work throws after them, and still fails with that error", async () => {
    const { deps, audited } = createScene();
    const outcome = await enrolRepo(
      {
        ...deps,
        get repo(): EnrolRepoDeps["repo"] {
          throw new Error("scaffold unavailable");
        },
      },
      FIRST,
    ).catch((err: unknown) => (err as Error).message);
    const finished = audited.find(
      (entry) => entry.event_type === "onboard_enrol_finished",
    );

    expect({ outcome, finished: finished?.payload }).toEqual({
      outcome: "scaffold unavailable",
      finished: expect.objectContaining({
        tried: ALL_FOUR,
        succeeded: ALL_FOUR,
      }),
    });
  });

  it("writes onboard_enrol_finished saying only the webhook was tried and set when the callback's settings throw after it", async () => {
    const { deps, audited } = createScene();
    const outcome = await enrolRepo(
      {
        ...deps,
        get settings(): EnrolRepoDeps["settings"] {
          throw new Error("settings unavailable");
        },
      },
      FIRST,
    ).catch((err: unknown) => (err as Error).message);
    const finished = audited.find(
      (entry) => entry.event_type === "onboard_enrol_finished",
    );

    expect({ outcome, finished: finished?.payload }).toEqual({
      outcome: "settings unavailable",
      finished: expect.objectContaining({
        tried: { ...NONE_OF_FOUR, webhook: true },
        succeeded: { ...NONE_OF_FOUR, webhook: true },
      }),
    });
  });

  it("fails a first onboarding, sets no variable and no secret, and writes onboard_enrol_finished with the webhook tried and not set, when lore-api does not serve the webhook route, so the line's retry reaches an upgraded pod", async () => {
    const { deps, events, audited } = createScene({
      webhook: {
        ok: false,
        reason: "lore-api answered 404",
        routeMissing: true,
      },
    });
    const outcome = await enrolRepo(deps, FIRST).catch(
      (err: unknown) => (err as Error).message,
    );
    const finished = audited.find(
      (entry) => entry.event_type === "onboard_enrol_finished",
    );

    expect({
      outcome,
      settingsWrites: events.filter((event) =>
        /^(variable|secret):/.test(event),
      ),
      finished: finished?.payload,
    }).toEqual({
      outcome:
        "lore-api does not serve the onboarding webhook route (lore-api answered 404): an upgrade of Lore is in progress, and this enrolment has to run again",
      settingsWrites: [],
      finished: expect.objectContaining({
        tried: { ...NONE_OF_FOUR, webhook: true },
        succeeded: NONE_OF_FOUR,
      }),
    });
  });

  it("fails with the comment's error, not the audit's, when the ticket comment is refused and the onboard_enrol_finished row cannot be written either", async () => {
    const { deps } = createScene({
      failing: [
        "secret:LORE_INGEST_TOKEN",
        "comment",
        "audit:onboard_enrol_finished",
      ],
    });

    await expect(enrolRepo(deps, { ...FIRST, issueNumber: 7 })).rejects.toThrow(
      "comment refused",
    );
  });

  it("throws when the onboard_enrol_finished row cannot be written", async () => {
    const { deps } = createScene({ failing: ["audit:onboard_enrol_finished"] });

    await expect(enrolRepo(deps, FIRST)).rejects.toThrow(
      new Error("audit:onboard_enrol_finished refused"),
    );
  });

  it("asks for the webhook of a first onboarding and not for the one of an Update setup, whose request set it", async () => {
    const first = createScene();
    const update = createScene();

    await enrolRepo(first.deps, FIRST);
    await enrolRepo(update.deps, UPDATE);

    expect({
      first: first.events.filter((event) => event === "webhook").length,
      update: update.events.filter((event) => event === "webhook").length,
      updateTried: (
        update.audited.at(-1)?.payload.tried as { webhook: boolean }
      ).webhook,
    }).toEqual({ first: 1, update: 0, updateTried: false });
  });

  it("reports a webhook that could not be set under Needs attention and goes on to commit the files, blocking no pull request", async () => {
    const { deps, events } = createScene({
      webhook: { ok: false, reason: "app_no_webhook_permission" },
    });
    const enrolment = await enrolRepo(deps, FIRST);

    expect({
      reported: enrolment.attention.includes(
        "the repository's webhook could not be set: app_no_webhook_permission",
      ),
      committedAfter: events.some((event) => event.startsWith("commit:")),
      blocked: enrolment.blocked,
    }).toEqual({ reported: true, committedAfter: true, blocked: undefined });
  });

  it("reports a webhook request that failed under Needs attention and goes on", async () => {
    const { deps } = createScene({ failing: ["webhook"] });
    const enrolment = await enrolRepo(deps, FIRST);

    expect({
      reported: enrolment.attention.includes(
        "the repository's webhook could not be set: webhook refused",
      ),
      blocked: enrolment.blocked,
    }).toEqual({ reported: true, blocked: undefined });
  });

  it("blocks the pull request of a first onboarding whose LORE_INGEST_URL variable could not be set, on a token install and on an identity install", async () => {
    const blocked = [];

    for (const ciAuth of ["token", "identity"] as const) {
      const { deps } = createScene({
        ciAuth,
        failing: ["variable:LORE_INGEST_URL"],
      });

      blocked.push((await enrolRepo(deps, FIRST)).blocked);
    }

    expect(blocked).toEqual([
      "no pull request is opened for acme/app, because its CI could not reach Lore: the `LORE_INGEST_URL` variable was not set",
      "no pull request is opened for acme/app, because its CI could not reach Lore: the `LORE_INGEST_URL` variable was not set",
    ]);
  });

  it("blocks the pull request of a first onboarding whose LORE_CI_AUTH variable could not be set, on a token install and on an identity install", async () => {
    const blocked = [];

    for (const ciAuth of ["token", "identity"] as const) {
      const { deps } = createScene({
        ciAuth,
        failing: ["variable:LORE_CI_AUTH"],
      });

      blocked.push((await enrolRepo(deps, FIRST)).blocked);
    }

    expect(blocked).toEqual([
      "no pull request is opened for acme/app, because its CI could not reach Lore: the `LORE_CI_AUTH` variable was not set to the install's mode",
      "no pull request is opened for acme/app, because its CI could not reach Lore: the `LORE_CI_AUTH` variable was not set to the install's mode",
    ]);
  });

  it("blocks the pull request of a first onboarding whose CI key could not be minted, having written neither LORE_CI_AUTH nor the secret", async () => {
    const { deps, events } = createScene({ failing: ["mint"] });
    const enrolment = await enrolRepo(deps, FIRST);

    expect({
      blocked: enrolment.blocked,
      wrote: events.filter((event) =>
        /LORE_CI_AUTH|LORE_INGEST_TOKEN/.test(event),
      ),
    }).toEqual({
      blocked:
        "no pull request is opened for acme/app, because its CI could not reach Lore: the `LORE_CI_AUTH` variable was not set to the install's mode",
      wrote: [],
    });
  });

  it("blocks the pull request of a first onboarding on a token install whose LORE_INGEST_TOKEN secret write was not confirmed", async () => {
    const { deps } = createScene({ failing: ["secret:LORE_INGEST_TOKEN"] });

    expect((await enrolRepo(deps, FIRST)).blocked).toBe(
      "no pull request is opened for acme/app, because its CI could not reach Lore: the `LORE_INGEST_TOKEN` secret was not confirmed",
    );
  });

  it("writes no LORE_INGEST_TOKEN secret on an identity install, and blocks no pull request for it", async () => {
    const { deps, events, audited } = createScene({ ciAuth: "identity" });
    const enrolment = await enrolRepo(deps, FIRST);

    expect({
      secretWrites: events.filter((event) => event.startsWith("secret:")),
      triedSecret: (
        audited.at(-1)?.payload.tried as { ingest_token_secret: boolean }
      ).ingest_token_secret,
      mode: audited.at(-1)?.payload.ci_auth_mode,
      blocked: enrolment.blocked,
    }).toEqual({
      secretWrites: [],
      triedSecret: false,
      mode: "identity",
      blocked: undefined,
    });
  });

  it("blocks no pull request of a first onboarding that set both variables and confirmed the secret", async () => {
    const { deps } = createScene();

    expect((await enrolRepo(deps, FIRST)).blocked).toBeUndefined();
  });

  it("blocks no pull request of an Update setup whose variables and secret could not be set", async () => {
    const { deps } = createScene({
      failing: [
        "variable:LORE_INGEST_URL",
        "variable:LORE_CI_AUTH",
        "secret:LORE_INGEST_TOKEN",
      ],
    });

    expect((await enrolRepo(deps, UPDATE)).blocked).toBeUndefined();
  });

  it("writes the onboard_enrol_finished row of a blocked first onboarding before it reports the block", async () => {
    const { deps, audited } = createScene({
      failing: ["variable:LORE_INGEST_URL"],
    });

    await enrolRepo(deps, FIRST);

    expect(
      (audited.at(-1)?.payload.succeeded as { ingest_url_variable: boolean })
        .ingest_url_variable,
    ).toBe(false);
  });

  it("writes nothing to GitHub before the onboard_enrol_started row", async () => {
    const { deps, events } = createScene();

    await enrolRepo(deps, FIRST);

    expect(
      githubWrites(
        events.slice(0, events.indexOf("audit:onboard_enrol_started")),
      ),
    ).toEqual([]);
  });
});
