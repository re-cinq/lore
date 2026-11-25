import { describe, expect, it } from "vitest";
import {
  handleFloorGitCredential,
  type FloorGitCredentialDeps,
  type RecordedRunStart,
} from "./git-credential.js";

const TOKEN = "floor-shared-token";
const REPO_URL = "https://github.com/re-cinq/lore";
const READER_RUN: RecordedRunStart = { startKind: "person", actorGithubId: 7 };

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
