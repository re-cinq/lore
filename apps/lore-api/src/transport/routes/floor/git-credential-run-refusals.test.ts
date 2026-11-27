import { describe, expect, it } from "vitest";
import {
  handleFloorGitCredential,
  type FloorGitCredentialDeps,
  type RecordedRunStart,
} from "./git-credential.js";

const TOKEN = "floor-shared-token";
const REPO_URL = "https://github.com/re-cinq/lore";
const READER_RUN: RecordedRunStart = {
  startKind: "person",
  actorGithubId: 7,
  githubRepoId: 2002,
};

function harness(overrides: Partial<FloorGitCredentialDeps> = {}) {
  const calls: string[] = [];
  const minted: string[] = [];
  const deps: FloorGitCredentialDeps = {
    tokens: [TOKEN],
    mint: async (repo) => {
      minted.push(repo);

      return "ghs_fresh";
    },
    isOnboarded: async () => true,
    audit: async () => {
      minted.push("audit");
    },
    runStart: async (runId) => {
      calls.push(`runStart:${runId}`);

      return READER_RUN;
    },
    permissionOf: async () => {
      calls.push("permissionOf");

      return "read";
    },
    cancelRun: async (runId) => {
      calls.push(`cancel:${runId}`);
    },
    ...overrides,
  };

  return { deps, calls, minted };
}

async function settle(
  deps: FloorGitCredentialDeps,
  bearer = TOKEN,
): Promise<unknown> {
  try {
    return await handleFloorGitCredential(deps, bearer, {
      repoUrl: REPO_URL,
      access: "write",
      runId: "run-1",
      visitId: "visit-1",
    });
  } catch {
    return "rejected";
  }
}

describe("handleFloorGitCredential run-start refusals", () => {
  it("answers 401 to a made-up bearer naming a run, and neither reads the run, asks GitHub, cancels it nor mints", async () => {
    const { deps, calls, minted } = harness();

    expect({ result: await settle(deps, "made-up"), calls, minted }).toEqual({
      result: { code: 401, body: { error: "bad-token" } },
      calls: [],
      minted: [],
    });
  });

  it("mints nothing when GitHub errors while asked for the starter's permission", async () => {
    const { deps, calls, minted } = harness({
      permissionOf: async () => {
        throw new Error("GitHub 502");
      },
    });

    expect({ result: await settle(deps), calls, minted }).toEqual({
      result: "rejected",
      calls: ["runStart:run-1"],
      minted: [],
    });
  });

  it("mints nothing when the run's recorded start cannot be read", async () => {
    const { deps, calls, minted } = harness({
      runStart: async () => {
        throw new Error("connection refused");
      },
    });

    expect({ result: await settle(deps), calls, minted }).toEqual({
      result: "rejected",
      calls: [],
      minted: [],
    });
  });

  it("refuses 403 starter_below_write and cancels the run when GitHub answers a level that is not write, maintain or admin", async () => {
    const { deps, calls, minted } = harness({
      permissionOf: async () => "triage",
    });

    expect({ result: await settle(deps), calls, minted }).toEqual({
      result: { code: 403, body: { error: "starter_below_write" } },
      calls: ["runStart:run-1", "cancel:run-1"],
      minted: [],
    });
  });
});

const LORE_APP_ID = 9001;

function loreAppHarness(start: RecordedRunStart) {
  const scene = harness({
    runStart: async (runId) => {
      scene.calls.push(`runStart:${runId}`);

      return start;
    },
    isLoreApp: async (repo, userId) => {
      scene.calls.push(`isLoreApp:${repo}:${userId}`);

      return userId === LORE_APP_ID;
    },
  });

  return scene;
}

describe("handleFloorGitCredential for a run Lore's own App started", () => {
  it("mints the credential and neither asks GitHub for a level nor cancels when the event's actor 9001 is Lore's own App", async () => {
    const { deps, calls, minted } = loreAppHarness({
      startKind: "event",
      actorGithubId: LORE_APP_ID,
      githubRepoId: 2002,
    });

    expect({ result: await settle(deps), calls, minted }).toEqual({
      result: {
        code: 200,
        body: { username: "x-access-token", password: "ghs_fresh" },
      },
      calls: ["runStart:run-1", "isLoreApp:re-cinq/lore:9001"],
      minted: ["re-cinq/lore", "audit"],
    });
  });

  it("refuses 403 starter_below_write and cancels an event run with no actor without asking whether it is Lore's own App", async () => {
    const { deps, calls, minted } = loreAppHarness({
      startKind: "event",
      actorGithubId: null,
      githubRepoId: 2002,
    });

    expect({ result: await settle(deps), calls, minted }).toEqual({
      result: { code: 403, body: { error: "starter_below_write" } },
      calls: ["runStart:run-1", "cancel:run-1"],
      minted: [],
    });
  });

  it("refuses 403 starter_below_write and cancels the run of person 7 with read, who is not Lore's own App", async () => {
    const { deps, calls, minted } = loreAppHarness(READER_RUN);

    expect({ result: await settle(deps), calls, minted }).toEqual({
      result: { code: 403, body: { error: "starter_below_write" } },
      calls: [
        "runStart:run-1",
        "isLoreApp:re-cinq/lore:7",
        "permissionOf",
        "cancel:run-1",
      ],
      minted: [],
    });
  });

  it("mints nothing and cancels nothing when GitHub errors while asked which user Lore's own App is", async () => {
    const { deps, calls, minted } = harness({
      isLoreApp: async () => {
        throw new Error("GitHub 502");
      },
    });

    expect({ result: await settle(deps), calls, minted }).toEqual({
      result: "rejected",
      calls: ["runStart:run-1"],
      minted: [],
    });
  });
});

function recordingFloorDeps(
  calls: string[],
  overrides: Partial<FloorGitCredentialDeps> = {},
): Partial<FloorGitCredentialDeps> {
  return {
    repoRecord: async (repo) => {
      calls.push(`repoRecord:${repo}`);

      return { githubId: 2002, settings: { review_below_write: true } };
    },
    runOpen: async (runId) => {
      calls.push(`runOpen:${runId}`);

      return true;
    },
    visitOpenFor: async (visitId, runId) => {
      calls.push(`visit:${visitId}:${runId}`);

      return true;
    },
    ...overrides,
  };
}

async function settleVisit(
  deps: FloorGitCredentialDeps,
  bearer = TOKEN,
): Promise<unknown> {
  try {
    return await handleFloorGitCredential(deps, bearer, {
      repoUrl: REPO_URL,
      access: "write",
      runId: "run-1",
      visitId: "visit-1",
    });
  } catch {
    return "rejected";
  }
}

describe("handleFloorGitCredential run and visit refusals (FR-184, FR-188, FR-189, FR-211)", () => {
  it("answers 401 to a made-up bearer naming a run and a visit, and asks neither lore.repos nor the floor about them", async () => {
    const calls: string[] = [];
    const { deps, minted } = harness(recordingFloorDeps(calls));

    expect({
      result: await settleVisit(deps, "made-up"),
      calls,
      minted,
    }).toEqual({
      result: { code: 401, body: { error: "bad-token" } },
      calls: [],
      minted: [],
    });
  });

  it("mints nothing and cancels nothing when the floor errors while asked for the visit", async () => {
    const calls: string[] = [];
    const { deps, minted } = harness(
      recordingFloorDeps(calls, {
        visitOpenFor: async () => {
          throw new Error("floor 500");
        },
      }),
    );
    const result = await settleVisit(deps);

    expect({ result, calls, minted }).toEqual({
      result: "rejected",
      calls: ["repoRecord:re-cinq/lore", "runOpen:run-1"],
      minted: [],
    });
  });

  it("mints nothing when the repository's record cannot be read", async () => {
    const calls: string[] = [];
    const { deps, minted } = harness(
      recordingFloorDeps(calls, {
        repoRecord: async () => {
          throw new Error("connection refused");
        },
      }),
    );

    expect({ result: await settleVisit(deps), minted }).toEqual({
      result: "rejected",
      minted: [],
    });
  });

  it("refuses 403 run_repo_mismatch for an event run under review_below_write rather than issuing it a read token", async () => {
    const calls: string[] = [];
    const { deps, minted } = harness({
      ...recordingFloorDeps(calls),
      runStart: async (runId) => {
        calls.push(`runStart:${runId}`);

        return { startKind: "event", actorGithubId: 7, githubRepoId: 9999 };
      },
      permissionOf: async () => {
        calls.push("permissionOf");

        return "read";
      },
    });

    expect({ result: await settleVisit(deps), calls, minted }).toEqual({
      result: { code: 403, body: { error: "run_repo_mismatch" } },
      calls: ["repoRecord:re-cinq/lore", "runStart:run-1"],
      minted: [],
    });
  });

  it("refuses 403 run_not_active for a finished event run under review_below_write rather than issuing it a read token", async () => {
    const calls: string[] = [];
    const { deps, minted } = harness({
      ...recordingFloorDeps(calls, {
        runOpen: async (runId) => {
          calls.push(`runOpen:${runId}`);

          return false;
        },
      }),
      runStart: async (runId) => {
        calls.push(`runStart:${runId}`);

        return { startKind: "event", actorGithubId: 7, githubRepoId: 2002 };
      },
    });

    expect({ result: await settleVisit(deps), calls, minted }).toEqual({
      result: { code: 403, body: { error: "run_not_active" } },
      calls: ["repoRecord:re-cinq/lore", "runStart:run-1", "runOpen:run-1"],
      minted: [],
    });
  });
});
