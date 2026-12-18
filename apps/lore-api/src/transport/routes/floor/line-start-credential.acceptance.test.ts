import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunView } from "@re-cinq/lore-shared/floor/floor-client.js";
import { recordedFloor } from "@re-cinq/lore-shared/floor/recorded-floor.js";
import {
  withRunStarts,
  type RunStartRow,
} from "@re-cinq/lore-shared/floor/run-starts.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import {
  handleFloorGitCredential,
  type FloorGitCredentialDeps,
} from "./git-credential.js";
import { handleLineStart, type LineStartDeps } from "./line-start.js";
import { startThroughRuns } from "./line-start-deps.js";

const NO_OWNERS = { listed: [], otherScopes: [], ownVersions: [] };
const LINE_START_TOKEN = "l".repeat(32);
const FLOOR_TOKEN = "floor-shared-token";
const REPO_GITHUB_ID = 77;
const ALICE = 4242;
const BOB = 5151;

const RUN: Omit<RunView, "id"> = {
  lineId: "request-intake",
  lineHash: "hash-1",
  repo: "github.com/acme/app",
  subjectKey: "issue:3",
  startItems: {},
  createdAt: "2026-12-03T10:00:00.000Z",
  outcome: null,
  reason: null,
  finishedAt: null,
};

function installation({ reviewBelowWrite }: { reviewBelowWrite: boolean }) {
  const runStarts = new Map<string, RunStartRow>();
  const levels = new Map([
    [ALICE, "write"],
    [BOB, "read"],
  ]);
  const minted: string[] = [];
  const cancelled: string[] = [];
  let started = 0;
  const { floor, requests } = recordedFloor(() => {
    started += 1;

    return { run: { ...RUN, id: `run-${started}` }, joined: false };
  });
  const recordingFloor = withRunStarts(floor, {
    githubRepoIdOf: async () => REPO_GITHUB_ID,
    record: async (row) => {
      runStarts.set(row.runId, row);
    },
  });
  const shared = {
    runStart: async (runId: string) => runStarts.get(runId) ?? null,
    permissionOf: async (_repo: string, userId: number) =>
      levels.get(userId) ?? "none",
    isLoreApp: async () => false,
    commentOf: async () => null,
    commentDays: 14,
    now: () => new Date("2026-12-18T12:00:00Z"),
    notice: async () => {},
    repoRecord: async () => ({
      githubId: REPO_GITHUB_ID,
      settings: { review_below_write: reviewBelowWrite },
    }),
  };
  const lineStart: LineStartDeps = {
    ...shared,
    tokens: [LINE_START_TOKEN],
    repos: ["acme/app"],
    lineOwners: async () => NO_OWNERS,
    shippedLines: async () => new Set(["implementation-loop"]),
    packLines: async () => new Set<string>(),
    floorConfigured: true,
    isOnboarded: async () => true,
    starterOf: async (_repo, issue) => ({
      open: true,
      githubId: issue === 3 ? ALICE : BOB,
    }),
    start: startThroughRuns(
      async (repo) => new FloorRuns(repo, recordingFloor),
    ),
    audit: async () => undefined,
  };
  const credential: FloorGitCredentialDeps = {
    ...shared,
    tokens: [FLOOR_TOKEN],
    mint: async (_repo, access) => {
      minted.push(access);

      return `ghs_${access}`;
    },
    isOnboarded: async () => true,
    audit: async () => undefined,
    cancelRun: async (runId) => {
      cancelled.push(runId);
    },
  };

  return {
    levels,
    minted,
    cancelled,
    floorStarts: () =>
      requests.filter((request) => request.path.endsWith("/start")).length,
    startFor: async (issue: number) =>
      handleLineStart(lineStart, LINE_START_TOKEN, "request-intake", {
        repo: "github.com/acme/app",
        startItems: {
          issue_url: {
            kind: "value",
            ref: `https://github.com/acme/app/issues/${issue}`,
            by: "poller",
          },
        },
      }),
    startOnFloor: () =>
      floor.lines.start("request-intake", {
        repo: "github.com/acme/app",
        startItems: {},
      }),
    credentialFor: (runId: string) =>
      handleFloorGitCredential(credential, FLOOR_TOKEN, {
        repoUrl: "https://github.com/acme/app",
        access: "write",
        runId,
        visitId: "visit-1",
      }),
  };
}

function runIdOf(answer: Awaited<ReturnType<typeof handleLineStart>>): string {
  return "run" in answer.body ? answer.body.run.id : `refused ${answer.code}`;
}

describe("a line start through lore-api, then the git credential of its run", () => {
  beforeEach(() => {
    vi.stubEnv("GITHUB_HOST", "github.com");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gives the run of an author with write the write credential it asks for", async () => {
    const lore = installation({ reviewBelowWrite: false });
    const runId = runIdOf(await lore.startFor(3));

    expect({
      runId,
      credential: await lore.credentialFor(runId),
      minted: lore.minted,
    }).toEqual({
      runId: "run-1",
      credential: {
        code: 200,
        body: { username: "x-access-token", password: "ghs_write" },
      },
      minted: ["write"],
    });
  });

  it("gives the run of an author below write a read-only credential where review_below_write is on", async () => {
    const lore = installation({ reviewBelowWrite: true });
    const runId = runIdOf(await lore.startFor(4));

    expect({
      runId,
      credential: await lore.credentialFor(runId),
      minted: lore.minted,
    }).toEqual({
      runId: "run-1",
      credential: {
        code: 200,
        body: { username: "x-access-token", password: "ghs_read" },
      },
      minted: ["read"],
    });
  });

  it("refuses an author below write at the start where review_below_write is off, starting nothing on the floor", async () => {
    const lore = installation({ reviewBelowWrite: false });
    const answer = await lore.startFor(4);

    expect({
      answer: answer.body,
      floorStarts: lore.floorStarts(),
    }).toEqual({
      answer: {
        type: "about:blank",
        title: "starter_below_write",
        status: 403,
        detail: "The issue's author has no write access to the repository.",
      },
      floorStarts: 0,
    });
  });

  it("refuses the next credential, and cancels the run, once its author has lost write access", async () => {
    const lore = installation({ reviewBelowWrite: false });
    const runId = runIdOf(await lore.startFor(3));

    const before = await lore.credentialFor(runId);

    lore.levels.set(ALICE, "read");

    expect({
      before: before.code,
      after: await lore.credentialFor(runId),
      minted: lore.minted,
      cancelled: lore.cancelled,
    }).toEqual({
      before: 200,
      after: { code: 403, body: { error: "starter_below_write" } },
      minted: ["write"],
      cancelled: [runId],
    });
  });

  it("refuses the credential of a run started on the floor itself, which Lore holds no start of, as run_start_unknown", async () => {
    const lore = installation({ reviewBelowWrite: true });
    const { run } = await lore.startOnFloor();

    expect({
      credential: await lore.credentialFor(run.id),
      minted: lore.minted,
    }).toEqual({
      credential: { code: 403, body: { error: "run_start_unknown" } },
      minted: [],
    });
  });
});
