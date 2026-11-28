import { describe, it, expect } from "vitest";
import {
  handleFloorGitCredential,
  type FloorGitCredentialDeps,
  type GitCredentialMint,
} from "./git-credential.js";

const TOKEN = "floor-shared-token";

const SCHEDULED = {
  repoUrl: "https://github.com/Acme/App",
  access: "write" as const,
  runId: "run-1",
  visitId: "visit-1",
  start: { kind: "schedule" as const, name: "nightly-digest" },
};

interface Asked {
  minted: string[];
  audits: GitCredentialMint[];
  cancelled: string[];
}

function depsWith(
  overrides: Partial<FloorGitCredentialDeps>,
): FloorGitCredentialDeps & Asked {
  const asked: Asked = { minted: [], audits: [], cancelled: [] };

  return {
    ...asked,
    tokens: [TOKEN],
    mint: async (repo, access) => {
      asked.minted.push(`${repo}:${access}`);

      return "ghs_fresh";
    },
    isOnboarded: async () => true,
    audit: async (mint) => {
      asked.audits.push(mint);
    },
    runStart: async () => null,
    runRepo: async () => ({ repo: "github.com/acme/app" }),
    runOpen: async () => true,
    visitOpenFor: async () => true,
    cancelRun: async (runId) => {
      asked.cancelled.push(runId);
    },
    ...overrides,
  };
}

describe("handleFloorGitCredential for a run lore-api holds no start record of", () => {
  it("mints the requested access and audits the schedule's name when the floor says its schedule started the run and its record names the requested repository in any letter case", async () => {
    const deps = depsWith({});

    const result = await handleFloorGitCredential(deps, TOKEN, SCHEDULED);

    expect({ result, minted: deps.minted, audits: deps.audits }).toEqual({
      result: {
        code: 200,
        body: { username: "x-access-token", password: "ghs_fresh" },
      },
      minted: ["Acme/App:write"],
      audits: [
        {
          repo: "Acme/App",
          access: "write",
          actor: "floor",
          floorSchedule: "nightly-digest",
        },
      ],
    });
  });

  it("refuses 403 run_start_unknown and mints nothing when it has no way to read the floor's record of the run's repository", async () => {
    const deps = depsWith({ runRepo: undefined });

    const result = await handleFloorGitCredential(deps, TOKEN, SCHEDULED);

    expect({ result, minted: deps.minted }).toEqual({
      result: { code: 403, body: { error: "run_start_unknown" } },
      minted: [],
    });
  });

  it("refuses 403 run_not_active and mints nothing when the floor has no run of that id", async () => {
    const deps = depsWith({ runRepo: async () => null });

    const result = await handleFloorGitCredential(deps, TOKEN, SCHEDULED);

    expect({ result, minted: deps.minted }).toEqual({
      result: { code: 403, body: { error: "run_not_active" } },
      minted: [],
    });
  });

  it("refuses 403 run_repo_mismatch and mints nothing when the floor's run belongs to no repository or to another one", async () => {
    const errors: string[] = [];
    const minted: string[] = [];

    for (const repo of [null, "github.com/acme/other", "gitlab.com/acme/app"]) {
      const deps = depsWith({ runRepo: async () => ({ repo }) });
      const result = await handleFloorGitCredential(deps, TOKEN, SCHEDULED);

      errors.push(`${result.code} ${JSON.stringify(result.body)}`);
      minted.push(...deps.minted);
    }

    expect({ errors, minted }).toEqual({
      errors: Array(3).fill('403 {"error":"run_repo_mismatch"}'),
      minted: [],
    });
  });

  it("refuses 403 run_not_active when the floor's run has finished and 403 visit_ended when the asking visit has reported, minting nothing either time", async () => {
    const finished = depsWith({ runOpen: async () => false });
    const reported = depsWith({ visitOpenFor: async () => false });

    const results = [
      await handleFloorGitCredential(finished, TOKEN, SCHEDULED),
      await handleFloorGitCredential(reported, TOKEN, SCHEDULED),
    ];

    expect({
      results,
      minted: [...finished.minted, ...reported.minted],
    }).toEqual({
      results: [
        { code: 403, body: { error: "run_not_active" } },
        { code: 403, body: { error: "visit_ended" } },
      ],
      minted: [],
    });
  });

  it("refuses 403 run_start_unknown without asking the floor about the run when start is absent or says a service started it", async () => {
    const askedFloor: string[] = [];
    const deps = depsWith({
      runRepo: async (runId) => {
        askedFloor.push(runId);

        return { repo: "github.com/acme/app" };
      },
    });
    const { start: _start, ...withoutStart } = SCHEDULED;

    const results = [
      await handleFloorGitCredential(deps, TOKEN, withoutStart),
      await handleFloorGitCredential(deps, TOKEN, {
        ...withoutStart,
        start: { kind: "service" },
      }),
    ];

    expect({ results, askedFloor, minted: deps.minted }).toEqual({
      results: Array(2).fill({
        code: 403,
        body: { error: "run_start_unknown" },
      }),
      askedFloor: [],
      minted: [],
    });
  });

  it("takes the starter from its own record and never asks the floor for the run's repository when a start is recorded, cancelling a run whose recorded starter is below write", async () => {
    const askedFloor: string[] = [];
    const deps = depsWith({
      runStart: async () => ({
        startKind: "person",
        actorGithubId: 123,
        githubRepoId: 2002,
      }),
      permissionOf: async () => "read",
      runRepo: async (runId) => {
        askedFloor.push(runId);

        return { repo: "github.com/acme/app" };
      },
    });

    const result = await handleFloorGitCredential(deps, TOKEN, SCHEDULED);

    expect({
      result,
      askedFloor,
      minted: deps.minted,
      cancelled: deps.cancelled,
      audits: deps.audits,
    }).toEqual({
      result: { code: 403, body: { error: "starter_below_write" } },
      askedFloor: [],
      minted: [],
      cancelled: ["run-1"],
      audits: [],
    });
  });
});
