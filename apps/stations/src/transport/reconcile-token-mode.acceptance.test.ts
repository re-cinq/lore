import { LORE_INGEST_WORKFLOW_CONTENT } from "@re-cinq/lore-shared";
import { initPool, resetPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetServiceStations } from "../events/runner/service-stations.js";
import { buildServer } from "./server.js";

vi.mock("../work/reconcile-repos/workflow-lock.js", () => ({
  withWorkflowLock: async (
    _pool: unknown,
    _repo: string,
    step: (session: unknown) => Promise<unknown>,
  ) => ({
    held: true,
    value: await step({ holdOnboarding: async () => true }),
  }),
}));

const STATION_TOKEN = "stations-token-mode-token";
const GITHUB_TOKEN = "ghp_reconcile_token_mode_test";
const FIXED_TIMESTAMP = "2026-11-26T04:00:00.000Z";
const INGEST_WORKFLOW_PATH = ".github/workflows/lore-ingest.yml";

const LEGACY_INGEST_WORKFLOW = `name: Lore Context Ingest
on:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  ingest:
    runs-on: ubuntu-latest
    steps:
      - name: Notify Lore to ingest
        env:
          LORE_INGEST_TOKEN: \${{ secrets.LORE_INGEST_TOKEN }}
          LORE_INGEST_URL: \${{ secrets.LORE_INGEST_URL || vars.LORE_API_URL }}
        run: curl -H "Authorization: Bearer \${LORE_INGEST_TOKEN}" "\${LORE_INGEST_URL}/api/ingest"
`;

const MOVED_INGEST_WORKFLOW = LEGACY_INGEST_WORKFLOW.replace(
  "LORE_INGEST_TOKEN: ${{ secrets.LORE_INGEST_TOKEN }}",
  "LORE_CI_AUTH: identity",
);

interface RepoRow {
  id: string;
  owner: string;
  name: string;
  full_name: string;
  github_id: string;
  owner_id: string;
  default_branch: string;
  ci_auth_mode: string | null;
  webhook_moved: boolean;
  workflow_moved: boolean;
  token_moved: boolean;
  ingest_secret_deleted: boolean;
  onboarding_pr_merged: boolean;
  last_ingested_at: string;
  settings: Record<string, unknown>;
}

interface BranchState {
  sha: string;
  files: Map<string, string>;
}

interface PullRecord {
  number: number;
  title: string;
  body: string;
  headBranch: string;
  headSha: string;
  baseBranch: string;
  state: "open" | "closed";
  mergedAt: string | null;
  labels: string[];
}

interface SecretWriteRecord {
  name: string;
  plaintext: string;
  keyId: string;
}

interface RepoGithubState {
  row: RepoRow;
  branches: Map<string, BranchState>;
  pulls: PullRecord[];
  nextPrNumber: number;
  secretWrites: SecretWriteRecord[];
  secretDeletes: string[];
  secretDeleteAttempts: string[];
}

interface SodiumBox {
  ready: Promise<void>;
  base64_variants: { ORIGINAL: number };
  crypto_box_keypair: () => { publicKey: Uint8Array; privateKey: Uint8Array };
  crypto_box_seal_open: (
    cipher: Uint8Array,
    pk: Uint8Array,
    sk: Uint8Array,
  ) => Uint8Array;
  from_base64: (b64: string, variant: number) => Uint8Array;
  to_base64: (bytes: Uint8Array, variant: number) => string;
  to_string: (bytes: Uint8Array) => string;
}

interface LoreApiState {
  repos: RepoRow[];
  installMode: "identity" | "token";
  movesOn: boolean;
  sharedTokenWithdrawn?: boolean;
  mintedTokens: Map<string, string[]>;
  mintSequence: number;
  mintAnswers?: Map<string, { status: number; body: unknown }>;
  failReconcile?: Set<string>;
}

const ORIGINAL_FETCH = globalThis.fetch;

describe("reconcile-repos token-mode move (FR-253, FR-308, FR-242, FR-243, FR-251, FR-252)", () => {
  const servers: Server[] = [];

  afterEach(async () => {
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetPool();
    resetServiceStations();
    await Promise.all(servers.splice(0).map(closeServer));
  });

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-253",
  })(
    "replaces LORE_INGEST_TOKEN with the repository's stored CI token without opening a pull request, records token_moved, and writes nothing on the next run",
    async () => {
      const repos = [
        repoRow("r-tok", "acme/tok-app", "301", {
          ci_auth_mode: null,
          webhook_moved: true,
          workflow_moved: false,
          token_moved: false,
        }),
      ];
      const github = await installGithubStub({
        initial: {
          "acme/tok-app": initialGithubState(repos[0], {
            [INGEST_WORKFLOW_PATH]: LORE_INGEST_WORKFLOW_CONTENT,
          }),
        },
      });
      const api = await startMockLoreApi(servers, {
        repos,
        installMode: "token",
        movesOn: true,
      });

      configureTestEnv(api.baseUrl);
      installRepoPoolStub(repos);

      const firstRun = await invokeReconcileStation();

      expect(
        snapshotFirstTokenMove(firstRun, repos[0], github, api.state),
      ).toEqual({
        status: 200,
        summary:
          "repository moves: 1 moved (acme/tok-app), 0 pending, 0 failed",
        ciAuthMode: "token",
        tokenMoved: true,
        workflowMoved: false,
        secretWriteNames: ["LORE_INGEST_TOKEN"],
        secretMatchesMinted: true,
        secretDeletes: [],
        branchCount: 1,
        prCount: 0,
      });

      const secondRun = await invokeReconcileStation();

      expect(snapshotSecondTokenMove(secondRun, github, api.state)).toEqual({
        status: 200,
        summary:
          "repository moves: 1 moved (acme/tok-app), 0 pending, 0 failed",
        totalSecretWrites: 1,
        totalMintedTokens: 1,
        prCount: 0,
      });
    },
    60_000,
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-308",
  })(
    "leaves token_moved false and continues to remaining repositories when writing LORE_INGEST_TOKEN fails, then moves it on the next run",
    async () => {
      const repos: [RepoRow, RepoRow] = [
        repoRow("r-fail", "acme/fail-first", "302", {
          ci_auth_mode: "token",
          webhook_moved: true,
          workflow_moved: false,
          token_moved: false,
        }),
        repoRow("r-second", "acme/second", "303", {
          ci_auth_mode: "token",
          webhook_moved: true,
          workflow_moved: false,
          token_moved: false,
        }),
      ];
      const github = await installGithubStub({
        initial: {
          "acme/fail-first": initialGithubState(repos[0], {
            [INGEST_WORKFLOW_PATH]: LORE_INGEST_WORKFLOW_CONTENT,
          }),
          "acme/second": initialGithubState(repos[1], {
            [INGEST_WORKFLOW_PATH]: LORE_INGEST_WORKFLOW_CONTENT,
          }),
        },
        failSecretRepos: new Set(["acme/fail-first"]),
      });
      const api = await startMockLoreApi(servers, {
        repos,
        installMode: "token",
        movesOn: true,
      });

      configureTestEnv(api.baseUrl);
      installRepoPoolStub(repos);

      const firstRun = await invokeReconcileStation();

      expect(snapshotPartialFailureRun(firstRun, repos, github)).toEqual({
        status: 200,
        summary:
          "repository moves: 1 moved (acme/second), 0 pending, 1 failed (acme/fail-first)",
        failFirstTokenMoved: false,
        secondTokenMoved: true,
        secondSecretCount: 1,
        failFirstPrCount: 0,
        secondPrCount: 0,
      });

      github.failSecretRepos.clear();

      const secondRun = await invokeReconcileStation();

      expect(
        snapshotRetrySuccessRun(secondRun, repos[0], github, api.state),
      ).toEqual({
        status: 200,
        summary:
          "repository moves: 2 moved (acme/fail-first, acme/second), 0 pending, 0 failed",
        failFirstTokenMoved: true,
        failFirstSecretMatchesLastMinted: true,
        secondSecretCount: 1,
      });
    },
    60_000,
  );

  it("leaves LORE_INGEST_TOKEN untouched and opens the identity pull request on an identity install, and runs neither when repository moves are off", async () => {
    const repos = [
      repoRow("r-id", "acme/id-app", "304", {
        ci_auth_mode: "identity",
        webhook_moved: true,
        workflow_moved: false,
        token_moved: false,
      }),
    ];
    const github = await installGithubStub({
      initial: {
        "acme/id-app": initialGithubState(repos[0], {
          [INGEST_WORKFLOW_PATH]: LORE_INGEST_WORKFLOW_CONTENT,
        }),
      },
    });
    const api = await startMockLoreApi(servers, {
      repos,
      installMode: "identity",
      movesOn: false,
    });

    configureTestEnv(api.baseUrl);
    installRepoPoolStub(repos);

    const movesOffRun = await invokeReconcileStation();

    expect({
      summary: summaryOf(movesOffRun.payload),
      ...snapshotIdentityRun(
        movesOffRun.statusCode,
        repos[0],
        github,
        api.state,
      ),
    }).toEqual({
      status: 200,
      summary:
        "repository moves are off: lore-api answered the reconcile 503 (LORE_REPOSITORY_MOVES is not true)",
      tokenMoved: false,
      secretWrites: 0,
      secretDeletes: 0,
      prCount: 0,
      mintedCount: 0,
    });

    api.state.movesOn = true;

    const identityRun = await invokeReconcileStation();

    expect(
      snapshotIdentityRun(identityRun.statusCode, repos[0], github, api.state),
    ).toEqual({
      status: 200,
      tokenMoved: false,
      secretWrites: 0,
      secretDeletes: 0,
      prCount: 1,
      mintedCount: 0,
    });
  }, 60_000);

  it.each([
    {
      label: "answers 500",
      answer: { status: 500, body: { error: "internal" } },
    },
    {
      label: "answers 201 with no token",
      answer: { status: 201, body: { ci_auth: "token" } },
    },
  ])(
    "writes no LORE_INGEST_TOKEN, keeps token_moved false and reports the repository failed when lore-api's ci-token route $label, and still moves the next repository",
    async ({ answer }) => {
      const repos = [
        repoRow("r-mint", "acme/mint-broken", "305", {
          ci_auth_mode: "token",
          webhook_moved: true,
        }),
        repoRow("r-ok", "acme/mint-ok", "306", {
          ci_auth_mode: "token",
          webhook_moved: true,
        }),
      ];
      const github = await installGithubStub({
        initial: {
          "acme/mint-broken": initialGithubState(repos[0], {
            [INGEST_WORKFLOW_PATH]: LORE_INGEST_WORKFLOW_CONTENT,
          }),
          "acme/mint-ok": initialGithubState(repos[1], {
            [INGEST_WORKFLOW_PATH]: LORE_INGEST_WORKFLOW_CONTENT,
          }),
        },
      });
      const api = await startMockLoreApi(servers, {
        repos,
        installMode: "token",
        movesOn: true,
        mintAnswers: new Map([["acme/mint-broken", answer]]),
      });

      configureTestEnv(api.baseUrl);
      installRepoPoolStub(repos);

      const run = await invokeReconcileStation();

      expect({
        status: run.statusCode,
        summary: summaryOf(run.payload),
        brokenTokenMoved: repos[0].token_moved,
        brokenSecretWrites:
          github.repos.get("acme/mint-broken")?.secretWrites.length,
        brokenPrCount: github.repos.get("acme/mint-broken")?.pulls.length,
        okTokenMoved: repos[1].token_moved,
      }).toEqual({
        status: 200,
        summary:
          "repository moves: 1 moved (acme/mint-ok), 0 pending, 1 failed (acme/mint-broken)",
        brokenTokenMoved: false,
        brokenSecretWrites: 0,
        brokenPrCount: 0,
        okTokenMoved: true,
      });
    },
    60_000,
  );

  it("mints no key and writes no LORE_INGEST_TOKEN for a token-mode repository whose reconcile lore-api answers 500", async () => {
    const repos = [
      repoRow("r-rec", "acme/reconcile-broken", "307", {
        ci_auth_mode: "token",
        webhook_moved: true,
      }),
    ];
    const github = await installGithubStub({
      initial: {
        "acme/reconcile-broken": initialGithubState(repos[0], {
          [INGEST_WORKFLOW_PATH]: LORE_INGEST_WORKFLOW_CONTENT,
        }),
      },
    });
    const api = await startMockLoreApi(servers, {
      repos,
      installMode: "token",
      movesOn: true,
      failReconcile: new Set(["acme/reconcile-broken"]),
    });

    configureTestEnv(api.baseUrl);
    installRepoPoolStub(repos);

    const run = await invokeReconcileStation();
    const after = github.repos.get("acme/reconcile-broken");

    expect({
      status: run.statusCode,
      summary: summaryOf(run.payload),
      tokenMoved: repos[0].token_moved,
      secretWrites: after?.secretWrites.length,
      prCount: after?.pulls.length,
      mintedCount: (api.state.mintedTokens.get("acme/reconcile-broken") ?? [])
        .length,
    }).toEqual({
      status: 200,
      summary:
        "repository moves: 0 moved, 0 pending, 1 failed (acme/reconcile-broken)",
      tokenMoved: false,
      secretWrites: 0,
      prCount: 0,
      mintedCount: 0,
    });
  }, 60_000);

  it("still writes LORE_INGEST_TOKEN and records token_moved for a token-mode repository whose workflow_moved is already true", async () => {
    const repos = [
      repoRow("r-wf", "acme/workflow-already-moved", "308", {
        ci_auth_mode: "token",
        webhook_moved: true,
        workflow_moved: true,
        token_moved: false,
      }),
    ];
    const github = await installGithubStub({
      initial: {
        "acme/workflow-already-moved": initialGithubState(repos[0], {
          [INGEST_WORKFLOW_PATH]: LORE_INGEST_WORKFLOW_CONTENT,
        }),
      },
    });
    const api = await startMockLoreApi(servers, {
      repos,
      installMode: "token",
      movesOn: true,
    });

    configureTestEnv(api.baseUrl);
    installRepoPoolStub(repos);

    const run = await invokeReconcileStation();

    expect(snapshotFirstTokenMove(run, repos[0], github, api.state)).toEqual({
      status: 200,
      summary:
        "repository moves: 1 moved (acme/workflow-already-moved), 0 pending, 0 failed",
      ciAuthMode: "token",
      tokenMoved: true,
      workflowMoved: true,
      secretWriteNames: ["LORE_INGEST_TOKEN"],
      secretMatchesMinted: true,
      secretDeletes: [],
      branchCount: 1,
      prCount: 0,
    });
  }, 60_000);

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-486",
  })(
    "deletes each repository's LORE_INGEST_TOKEN once lore-api answers the shared token withdrawn on an identity install, moved or not, and asks GitHub nothing on the next run",
    async () => {
      const repos = [
        repoRow("r-a", "acme/id-moved", "311", {
          webhook_moved: true,
          workflow_moved: true,
        }),
        repoRow("r-b", "acme/id-pending", "312", { webhook_moved: true }),
      ];
      const github = await installGithubStub({
        initial: legacyGithubStates(repos),
      });
      const api = await startMockLoreApi(servers, {
        repos,
        installMode: "identity",
        movesOn: true,
        sharedTokenWithdrawn: true,
      });

      configureTestEnv(api.baseUrl);
      installRepoPoolStub(repos);

      const firstRun = await invokeReconcileStation();
      const afterFirst = secretDeletesOf(github, repos);
      const secondRun = await invokeReconcileStation();

      expect({
        firstSummary: summaryOf(firstRun.payload),
        afterFirst,
        recorded: repos.map((repo) => repo.ingest_secret_deleted),
        secondSummary: summaryOf(secondRun.payload),
        attemptsAfterSecond: secretDeleteAttemptsOf(github, repos),
        secretWrites: repos.map(
          (repo) =>
            requireRepoGithub(github, repo.full_name).secretWrites.length,
        ),
      }).toEqual({
        firstSummary:
          "repository moves: 1 moved (acme/id-moved), 1 pending (acme/id-pending), 0 failed",
        afterFirst: [["LORE_INGEST_TOKEN"], ["LORE_INGEST_TOKEN"]],
        recorded: [true, true],
        secondSummary:
          "repository moves: 1 moved (acme/id-moved), 1 pending (acme/id-pending), 0 failed",
        attemptsAfterSecond: [1, 1],
        secretWrites: [0, 0],
      });
    },
    60_000,
  );

  it("deletes no LORE_INGEST_TOKEN after the withdrawal on a token install, whose secret holds the repository's own CI token", async () => {
    const repos = [
      repoRow("r-tok", "acme/tok-kept", "313", {
        ci_auth_mode: "token",
        webhook_moved: true,
      }),
    ];
    const github = await installGithubStub({
      initial: legacyGithubStates(repos),
    });
    const api = await startMockLoreApi(servers, {
      repos,
      installMode: "token",
      movesOn: true,
      sharedTokenWithdrawn: true,
    });

    configureTestEnv(api.baseUrl);
    installRepoPoolStub(repos);

    const run = await invokeReconcileStation();

    expect({
      summary: summaryOf(run.payload),
      deleteAttempts: secretDeleteAttemptsOf(github, repos),
      secretWriteNames: requireRepoGithub(
        github,
        "acme/tok-kept",
      ).secretWrites.map((entry) => entry.name),
      recorded: repos[0].ingest_secret_deleted,
    }).toEqual({
      summary: "repository moves: 1 moved (acme/tok-kept), 0 pending, 0 failed",
      deleteAttempts: [0],
      secretWriteNames: ["LORE_INGEST_TOKEN"],
      recorded: false,
    });
  }, 60_000);

  it("deletes no LORE_INGEST_TOKEN on an identity install while lore-api answers the shared token not withdrawn", async () => {
    const repos = [
      repoRow("r-held", "acme/id-held", "314", {
        webhook_moved: true,
        workflow_moved: true,
      }),
    ];
    const github = await installGithubStub({
      initial: legacyGithubStates(repos),
    });
    const api = await startMockLoreApi(servers, {
      repos,
      installMode: "identity",
      movesOn: true,
      sharedTokenWithdrawn: false,
    });

    configureTestEnv(api.baseUrl);
    installRepoPoolStub(repos);

    const run = await invokeReconcileStation();

    expect({
      summary: summaryOf(run.payload),
      deleteAttempts: secretDeleteAttemptsOf(github, repos),
      recorded: repos[0].ingest_secret_deleted,
    }).toEqual({
      summary: "repository moves: 1 moved (acme/id-held), 0 pending, 0 failed",
      deleteAttempts: [0],
      recorded: false,
    });
  }, 60_000);

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-487",
  })(
    "keeps moving a repository whose LORE_INGEST_TOKEN deletion GitHub refuses, deletes the next repository's, names the refused one in the summary, and deletes it on the next run",
    async () => {
      const repos = [
        repoRow("r-refused", "acme/del-refused", "315", {
          webhook_moved: true,
        }),
        repoRow("r-next", "acme/del-next", "316", {
          webhook_moved: true,
          workflow_moved: true,
        }),
      ];
      const github = await installGithubStub({
        initial: legacyGithubStates(repos),
        failDeleteRepos: new Set(["acme/del-refused"]),
      });
      const api = await startMockLoreApi(servers, {
        repos,
        installMode: "identity",
        movesOn: true,
        sharedTokenWithdrawn: true,
      });

      configureTestEnv(api.baseUrl);
      installRepoPoolStub(repos);

      const firstRun = await invokeReconcileStation();
      const afterFirst = {
        summary: summaryOf(firstRun.payload),
        deletes: secretDeletesOf(github, repos),
        recorded: repos.map((repo) => repo.ingest_secret_deleted),
        refusedPrCount: requireRepoGithub(github, "acme/del-refused").pulls
          .length,
      };

      github.failDeleteRepos.clear();

      const secondRun = await invokeReconcileStation();

      expect({
        afterFirst,
        secondSummary: summaryOf(secondRun.payload),
        deletes: secretDeletesOf(github, repos),
        recorded: repos.map((repo) => repo.ingest_secret_deleted),
        attempts: secretDeleteAttemptsOf(github, repos),
      }).toEqual({
        afterFirst: {
          summary:
            "repository moves: 1 moved (acme/del-next), 1 pending (acme/del-refused), 0 failed; LORE_INGEST_TOKEN not deleted: acme/del-refused",
          deletes: [[], ["LORE_INGEST_TOKEN"]],
          recorded: [false, true],
          refusedPrCount: 1,
        },
        secondSummary:
          "repository moves: 1 moved (acme/del-next), 1 pending (acme/del-refused), 0 failed",
        deletes: [["LORE_INGEST_TOKEN"], ["LORE_INGEST_TOKEN"]],
        recorded: [true, true],
        attempts: [2, 1],
      });
    },
    60_000,
  );

  it("records a LORE_INGEST_TOKEN that GitHub does not hold as deleted, without naming the repository in the summary", async () => {
    const repos = [
      repoRow("r-absent", "acme/never-had-it", "317", {
        webhook_moved: true,
        workflow_moved: true,
      }),
    ];
    const github = await installGithubStub({
      initial: legacyGithubStates(repos),
      absentSecretRepos: new Set(["acme/never-had-it"]),
    });
    const api = await startMockLoreApi(servers, {
      repos,
      installMode: "identity",
      movesOn: true,
      sharedTokenWithdrawn: true,
    });

    configureTestEnv(api.baseUrl);
    installRepoPoolStub(repos);

    const run = await invokeReconcileStation();

    expect({
      summary: summaryOf(run.payload),
      attempts: secretDeleteAttemptsOf(github, repos),
      recorded: repos[0].ingest_secret_deleted,
    }).toEqual({
      summary:
        "repository moves: 1 moved (acme/never-had-it), 0 pending, 0 failed",
      attempts: [1],
      recorded: true,
    });
  }, 60_000);
});

type GithubRepos = { repos: Map<string, RepoGithubState> };

function legacyGithubStates(repos: RepoRow[]): Record<string, RepoGithubState> {
  return Object.fromEntries(
    repos.map((repo) => [
      repo.full_name,
      initialGithubState(repo, {
        [INGEST_WORKFLOW_PATH]: repo.workflow_moved
          ? MOVED_INGEST_WORKFLOW
          : LEGACY_INGEST_WORKFLOW,
      }),
    ]),
  );
}

function secretDeletesOf(github: GithubRepos, repos: RepoRow[]): string[][] {
  return repos.map((repo) => [
    ...requireRepoGithub(github, repo.full_name).secretDeletes,
  ]);
}

function secretDeleteAttemptsOf(
  github: GithubRepos,
  repos: RepoRow[],
): number[] {
  return repos.map(
    (repo) =>
      requireRepoGithub(github, repo.full_name).secretDeleteAttempts.length,
  );
}

function snapshotFirstTokenMove(
  run: { statusCode: number; payload: string },
  repo: RepoRow,
  github: { repos: Map<string, RepoGithubState> },
  apiState: LoreApiState,
) {
  const repoGithub = requireRepoGithub(github, repo.full_name);
  const minted = mintedTokensFor(apiState, repo.full_name);

  return {
    status: run.statusCode,
    summary: summaryOf(run.payload),
    ciAuthMode: repo.ci_auth_mode,
    tokenMoved: repo.token_moved,
    workflowMoved: repo.workflow_moved,
    secretWriteNames: repoGithub.secretWrites.map((entry) => entry.name),
    secretMatchesMinted: singleSecretMatches(repoGithub.secretWrites, minted),
    secretDeletes: repoGithub.secretDeletes,
    branchCount: repoGithub.branches.size,
    prCount: repoGithub.pulls.length,
  };
}

function snapshotSecondTokenMove(
  run: { statusCode: number; payload: string },
  github: { repos: Map<string, RepoGithubState> },
  apiState: LoreApiState,
) {
  const repoGithub = requireRepoGithub(github, "acme/tok-app");

  return {
    status: run.statusCode,
    summary: summaryOf(run.payload),
    totalSecretWrites: repoGithub.secretWrites.length,
    totalMintedTokens: mintedTokensFor(apiState, "acme/tok-app").length,
    prCount: repoGithub.pulls.length,
  };
}

function snapshotPartialFailureRun(
  run: { statusCode: number; payload: string },
  repos: [RepoRow, RepoRow],
  github: { repos: Map<string, RepoGithubState> },
) {
  const failFirst = requireRepoGithub(github, "acme/fail-first");
  const second = requireRepoGithub(github, "acme/second");

  return {
    status: run.statusCode,
    summary: summaryOf(run.payload),
    failFirstTokenMoved: repos[0].token_moved,
    secondTokenMoved: repos[1].token_moved,
    secondSecretCount: second.secretWrites.length,
    failFirstPrCount: failFirst.pulls.length,
    secondPrCount: second.pulls.length,
  };
}

function snapshotRetrySuccessRun(
  run: { statusCode: number; payload: string },
  failFirstRow: RepoRow,
  github: { repos: Map<string, RepoGithubState> },
  apiState: LoreApiState,
) {
  const failFirst = requireRepoGithub(github, "acme/fail-first");
  const second = requireRepoGithub(github, "acme/second");
  const minted = mintedTokensFor(apiState, "acme/fail-first");

  return {
    status: run.statusCode,
    summary: summaryOf(run.payload),
    failFirstTokenMoved: failFirstRow.token_moved,
    failFirstSecretMatchesLastMinted: secretMatchesLastMinted(
      failFirst.secretWrites,
      minted,
    ),
    secondSecretCount: second.secretWrites.length,
  };
}

function snapshotIdentityRun(
  status: number,
  repo: RepoRow,
  github: { repos: Map<string, RepoGithubState> },
  apiState: LoreApiState,
) {
  const repoGithub = requireRepoGithub(github, repo.full_name);

  return {
    status,
    tokenMoved: repo.token_moved,
    secretWrites: repoGithub.secretWrites.length,
    secretDeletes: repoGithub.secretDeletes.length,
    prCount: repoGithub.pulls.length,
    mintedCount: mintedTokensFor(apiState, repo.full_name).length,
  };
}

function requireRepoGithub(
  github: { repos: Map<string, RepoGithubState> },
  fullName: string,
): RepoGithubState {
  const state = github.repos.get(fullName);

  enforceTrue(state !== undefined, Error, `missing repo state ${fullName}`);

  return state;
}

function mintedTokensFor(apiState: LoreApiState, fullName: string): string[] {
  return apiState.mintedTokens.get(fullName) ?? [];
}

function singleSecretMatches(
  writes: SecretWriteRecord[],
  minted: string[],
): boolean {
  return (
    writes.length === 1 &&
    minted.length === 1 &&
    writes[0].plaintext === minted[0]
  );
}

function secretMatchesLastMinted(
  writes: SecretWriteRecord[],
  minted: string[],
): boolean {
  return (
    writes.length === 1 &&
    minted.length >= 1 &&
    writes[0].plaintext === minted[minted.length - 1]
  );
}

async function invokeReconcileStation() {
  const server = buildServer();

  return server.inject({
    method: "POST",
    url: "/api/stations/reconcile-repos",
    headers: { authorization: `Bearer ${STATION_TOKEN}` },
  });
}

function summaryOf(payload: string): string {
  const parsed = JSON.parse(payload) as { summary?: string };

  return parsed.summary ?? payload;
}

function repoRow(
  id: string,
  fullName: string,
  githubId: string,
  overrides: Partial<RepoRow> = {},
): RepoRow {
  const [owner, name] = fullName.split("/");

  return {
    id,
    owner,
    name,
    full_name: fullName,
    github_id: githubId,
    owner_id: "900",
    default_branch: "main",
    ci_auth_mode: "identity",
    webhook_moved: false,
    workflow_moved: false,
    token_moved: false,
    ingest_secret_deleted: false,
    onboarding_pr_merged: true,
    last_ingested_at: FIXED_TIMESTAMP,
    settings: {},
    ...overrides,
  };
}

function initialGithubState(
  row: RepoRow,
  files: Record<string, string>,
): RepoGithubState {
  const branches = new Map<string, BranchState>([
    ["main", { sha: "main-sha-1", files: new Map(Object.entries(files)) }],
  ]);

  return {
    row,
    branches,
    pulls: [],
    nextPrNumber: 1,
    secretWrites: [],
    secretDeletes: [],
    secretDeleteAttempts: [],
  };
}

function configureTestEnv(loreApiUrl: string): void {
  vi.stubEnv("LORE_STATION_TOKEN", STATION_TOKEN);
  vi.stubEnv("LORE_API_URL", loreApiUrl);
  vi.stubEnv("GITHUB_TOKEN", GITHUB_TOKEN);
  vi.stubEnv("GITHUB_APP_ID", "");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "");
  vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "");
  vi.stubEnv("LORE_DB_HOST", "localhost");
  vi.stubEnv("LORE_DB_PORT", "5432");
  vi.stubEnv("LORE_DB_USER", "lore");
  vi.stubEnv("LORE_DB_PASSWORD", "lore");
  vi.stubEnv("LORE_DB_NAME", "lore");
  initPool();
}

function installRepoPoolStub(repos: RepoRow[]): void {
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation((async (
    sql: unknown,
    params: unknown[] = [],
  ) => runRepoSql(repos, String(sql), params)) as never);
}

function runRepoSql(repos: RepoRow[], sql: string, params: unknown[]) {
  if (/^\s*UPDATE\s+lore\.repos\b/i.test(sql)) {
    const matched = matchRepoRows(repos, sql, params);

    for (const row of matched) {
      applyRepoUpdate(row, sql, params);
    }

    return { rows: [], rowCount: matched.length };
  }

  if (/\bFROM\s+lore\.repos\b/i.test(sql)) {
    const rows = matchRepoRows(repos, sql, params).map((row) => ({ ...row }));

    return { rows, rowCount: rows.length };
  }

  return { rows: [], rowCount: 0 };
}

function matchRepoRows(
  repos: RepoRow[],
  sql: string,
  params: unknown[],
): RepoRow[] {
  const stringParams = params
    .filter((param) => typeof param === "string")
    .map((param) => param.toLowerCase());

  if (stringParams.length === 0) {
    return /onboarding_pr_merged\s*=\s*true/i.test(sql)
      ? repos.filter((row) => row.onboarding_pr_merged)
      : repos;
  }

  return repos.filter((row) =>
    [row.full_name, row.id, row.github_id].some((field) =>
      stringParams.includes(field.toLowerCase()),
    ),
  );
}

function applyRepoUpdate(row: RepoRow, sql: string, params: unknown[]): void {
  applyBooleanColumnUpdate(row, "workflow_moved", sql, params);
  applyBooleanColumnUpdate(row, "token_moved", sql, params);
  applyBooleanColumnUpdate(row, "webhook_moved", sql, params);
  applyBooleanColumnUpdate(row, "ingest_secret_deleted", sql, params);
}

function applyBooleanColumnUpdate(
  row: RepoRow,
  column:
    | "workflow_moved"
    | "token_moved"
    | "webhook_moved"
    | "ingest_secret_deleted",
  sql: string,
  params: unknown[],
): void {
  if (new RegExp(`${column}\\s*=\\s*true`, "i").test(sql)) {
    row[column] = true;
  }

  if (new RegExp(`${column}\\s*=\\s*false`, "i").test(sql)) {
    row[column] = false;
  }

  const paramMatch = new RegExp(`${column}\\s*=\\s*\\$(\\d+)`, "i").exec(sql);

  if (paramMatch) {
    row[column] = Boolean(params[Number(paramMatch[1]) - 1]);
  }
}

async function startMockLoreApi(
  servers: Server[],
  initial: Omit<LoreApiState, "mintedTokens" | "mintSequence">,
): Promise<{ baseUrl: string; state: LoreApiState }> {
  const state: LoreApiState = {
    ...initial,
    mintedTokens: new Map(),
    mintSequence: 0,
  };
  const server = createServer((req, res) => answerLoreRequest(state, req, res));

  servers.push(server);

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const { port } = server.address() as AddressInfo;

  return { baseUrl: `http://127.0.0.1:${port}`, state };
}

interface MockHttpResponse {
  writeHead: (
    status: number,
    headers?: Record<string, string>,
  ) => {
    end: (body?: string) => void;
  };
  end: (body?: string) => void;
}

function answerLoreRequest(
  state: LoreApiState,
  req: { url?: string; method?: string },
  res: MockHttpResponse,
): void {
  if (req.method !== "POST") {
    res.writeHead(404).end();

    return;
  }

  const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  const reconcileMatch = /^\/api\/repos\/([^/]+\/[^/]+)\/reconcile$/.exec(
    pathname,
  );

  if (reconcileMatch) {
    answerReconcile(state, reconcileMatch[1], res);

    return;
  }

  const tokenMatch = /^\/api\/repos\/([^/]+\/[^/]+)\/ci-token$/.exec(pathname);

  if (tokenMatch) {
    answerCiToken(state, tokenMatch[1], res);

    return;
  }

  res.writeHead(404).end();
}

function answerReconcile(
  state: LoreApiState,
  repoName: string,
  res: MockHttpResponse,
): void {
  if (!state.movesOn) {
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "repository_moves_off" }));

    return;
  }

  const repo = state.repos.find((entry) => entry.full_name === repoName);

  if (!repo) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));

    return;
  }

  if (state.failReconcile?.has(repoName)) {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "internal" }));

    return;
  }

  writeReconcileSuccess(state, repo, res);
}

function writeReconcileSuccess(
  state: LoreApiState,
  repo: RepoRow,
  res: MockHttpResponse,
): void {
  const ciAuth = repo.ci_auth_mode ? "kept" : "set";

  repo.ci_auth_mode = repo.ci_auth_mode ?? state.installMode;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      webhook: repo.webhook_moved ? "moved" : "pending",
      ci_auth: ciAuth,
      errors: [],
      ...(state.sharedTokenWithdrawn === undefined
        ? {}
        : { shared_token_withdrawn: state.sharedTokenWithdrawn }),
    }),
  );
}

function answerCiToken(
  state: LoreApiState,
  repoName: string,
  res: MockHttpResponse,
): void {
  const repo = state.repos.find((entry) => entry.full_name === repoName);

  if (!repo) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));

    return;
  }

  const forced = state.mintAnswers?.get(repoName);

  if (forced) {
    res.writeHead(forced.status, { "content-type": "application/json" });
    res.end(JSON.stringify(forced.body));

    return;
  }

  state.mintSequence += 1;
  const token = `lore_ci_${repo.name}_${state.mintSequence}`;
  const issued = state.mintedTokens.get(repoName) ?? [];

  issued.push(token);
  state.mintedTokens.set(repoName, issued);
  res.writeHead(201, { "content-type": "application/json" });
  res.end(JSON.stringify({ token, ci_auth: state.installMode }));
}

async function installGithubStub(config: {
  initial: Record<string, RepoGithubState>;
  failSecretRepos?: Set<string>;
  failDeleteRepos?: Set<string>;
  absentSecretRepos?: Set<string>;
}) {
  const sodium = await loadSodium();
  const keypair = sodium.crypto_box_keypair();
  const publicKey = sodium.to_base64(
    keypair.publicKey,
    sodium.base64_variants.ORIGINAL,
  );
  const repos = new Map(Object.entries(config.initial));
  const failSecretRepos = config.failSecretRepos ?? new Set<string>();
  const failDeleteRepos = config.failDeleteRepos ?? new Set<string>();
  const absentSecretRepos = config.absentSecretRepos ?? new Set<string>();

  globalThis.fetch = async (input, init) => {
    const req = await readFetchRequest(input, init);
    const url = new URL(req.url);

    if (url.hostname !== "api.github.com") {
      return ORIGINAL_FETCH(input, init);
    }

    return routeGithubRequest(
      repos,
      {
        method: req.method,
        pathname: decodeURIComponent(url.pathname),
        searchParams: url.searchParams,
        bodyText: req.bodyText,
      },
      {
        sodium,
        keypair,
        publicKey,
        failSecretRepos,
        failDeleteRepos,
        absentSecretRepos,
      },
    );
  };

  return { repos, failSecretRepos, failDeleteRepos };
}

async function loadSodium(): Promise<SodiumBox> {
  const spec = "libsodium-wrappers";
  const sodium = ((await import(spec)) as { default: SodiumBox }).default;

  await sodium.ready;

  return sodium;
}

interface GithubRequest {
  method: string;
  pathname: string;
  searchParams: URLSearchParams;
  bodyText: string;
}

interface SecretContext {
  sodium: SodiumBox;
  keypair: { publicKey: Uint8Array; privateKey: Uint8Array };
  publicKey: string;
  failSecretRepos: Set<string>;
  failDeleteRepos: Set<string>;
  absentSecretRepos: Set<string>;
}

function routeGithubRequest(
  repos: Map<string, RepoGithubState>,
  req: GithubRequest,
  secrets: SecretContext,
): Response {
  const repoMatch = /^\/repos\/([^/]+\/[^/]+)(?:\/(.*))?$/.exec(req.pathname);

  if (!repoMatch) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  const state = repos.get(repoMatch[1]);

  if (!state) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  return dispatchRepoSubpath(state, repoMatch[2] ?? "", req, secrets);
}

function dispatchRepoSubpath(
  state: RepoGithubState,
  subpath: string,
  req: GithubRequest,
  secrets: SecretContext,
): Response {
  if (subpath === "" && req.method === "GET") {
    return jsonResponse({
      id: Number(state.row.github_id),
      name: state.row.name,
      full_name: state.row.full_name,
      default_branch: state.row.default_branch,
      owner: { id: Number(state.row.owner_id), login: state.row.owner },
    });
  }

  if (subpath.startsWith("actions/secrets")) {
    return handleSecretsSubpath(state, subpath, req, secrets);
  }

  return dispatchGitAndPullSubpath(state, subpath, req);
}

function handleSecretsSubpath(
  state: RepoGithubState,
  subpath: string,
  req: GithubRequest,
  secrets: SecretContext,
): Response {
  if (subpath === "actions/secrets/public-key" && req.method === "GET") {
    return jsonResponse({ key_id: "key-1", key: secrets.publicKey });
  }

  const secretMatch = /^actions\/secrets\/([^/]+)$/.exec(subpath);

  return secretMatch
    ? handleNamedSecret(state, secretMatch[1], req, secrets)
    : jsonResponse({ message: "Not Found" }, 404);
}

function handleNamedSecret(
  state: RepoGithubState,
  name: string,
  req: GithubRequest,
  secrets: SecretContext,
): Response {
  if (req.method === "PUT") {
    return putRepoSecret(state, name, req.bodyText, secrets);
  }

  if (req.method === "DELETE") {
    return deleteRepoSecret(state, name, secrets);
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

function deleteRepoSecret(
  state: RepoGithubState,
  name: string,
  secrets: SecretContext,
): Response {
  state.secretDeleteAttempts.push(name);

  if (secrets.failDeleteRepos.has(state.row.full_name)) {
    return jsonResponse(
      { message: "Resource not accessible by integration" },
      403,
    );
  }

  if (secrets.absentSecretRepos.has(state.row.full_name)) {
    return jsonResponse({ message: "Not Found" }, 404);
  }
  state.secretDeletes.push(name);

  return new Response(null, { status: 204 });
}

function putRepoSecret(
  state: RepoGithubState,
  name: string,
  bodyText: string,
  secrets: SecretContext,
): Response {
  if (secrets.failSecretRepos.has(state.row.full_name)) {
    return jsonResponse({ message: "secret write refused" }, 500);
  }

  const body = JSON.parse(bodyText) as {
    encrypted_value: string;
    key_id: string;
  };
  const opened = secrets.sodium.crypto_box_seal_open(
    secrets.sodium.from_base64(
      body.encrypted_value,
      secrets.sodium.base64_variants.ORIGINAL,
    ),
    secrets.keypair.publicKey,
    secrets.keypair.privateKey,
  );

  state.secretWrites.push({
    name,
    plaintext: secrets.sodium.to_string(opened),
    keyId: body.key_id,
  });

  return new Response(null, { status: 204 });
}

function dispatchGitAndPullSubpath(
  state: RepoGithubState,
  subpath: string,
  req: GithubRequest,
): Response {
  if (subpath.startsWith("git/")) {
    return handleGitSubpath(state, subpath, req);
  }

  if (subpath.startsWith("contents/")) {
    return handleContentsSubpath(state, subpath, req);
  }

  if (subpath.startsWith("pulls") || subpath.startsWith("issues/")) {
    return handlePullsSubpath(state, subpath, req);
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

function handleGitSubpath(
  state: RepoGithubState,
  subpath: string,
  req: GithubRequest,
): Response {
  const refMatch = /^git\/refs?\/heads\/(.+)$/.exec(subpath);

  if (refMatch) {
    return handleHeadRef(state, refMatch[1], req.method);
  }

  if (subpath === "git/refs" && req.method === "POST") {
    return createGitRef(state, req.bodyText);
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

function handleHeadRef(
  state: RepoGithubState,
  branchName: string,
  method: string,
): Response {
  if (method === "GET") {
    return readHeadRef(state, branchName);
  }

  if (method === "DELETE") {
    state.branches.delete(branchName);

    return new Response(null, { status: 204 });
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

function readHeadRef(state: RepoGithubState, branchName: string): Response {
  const branch = state.branches.get(branchName);

  return branch
    ? jsonResponse({
        ref: `refs/heads/${branchName}`,
        object: { sha: branch.sha },
      })
    : jsonResponse({ message: "Not Found" }, 404);
}

function createGitRef(state: RepoGithubState, bodyText: string): Response {
  const body = JSON.parse(bodyText) as { ref: string; sha: string };
  const branchName = body.ref.replace(/^refs\/heads\//, "");

  if (state.branches.has(branchName)) {
    return jsonResponse({ message: "Reference already exists" }, 422);
  }

  const base = findBranchBySha(state, body.sha);

  state.branches.set(branchName, {
    sha: body.sha,
    files: new Map(base?.files ?? []),
  });

  return jsonResponse({ ref: body.ref, object: { sha: body.sha } }, 201);
}

function handleContentsSubpath(
  state: RepoGithubState,
  subpath: string,
  req: GithubRequest,
): Response {
  const path = subpath.slice("contents/".length);

  if (req.method === "GET") {
    return readFileContent(state, path, req.searchParams.get("ref"));
  }

  if (req.method === "PUT") {
    return writeFileToBranch(state, path, req.bodyText);
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

function readFileContent(
  state: RepoGithubState,
  path: string,
  rawRef: string | null,
): Response {
  const ref = (rawRef ?? state.row.default_branch).replace(/^heads\//, "");
  const content = branchAt(state, ref)?.files.get(path);

  if (content === undefined) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  return jsonResponse({
    type: "file",
    path,
    sha: shaFor(`${path}:${content}`),
    content: Buffer.from(content, "utf8").toString("base64"),
    encoding: "base64",
  });
}

function writeFileToBranch(
  state: RepoGithubState,
  filePath: string,
  bodyText: string,
): Response {
  const payload = JSON.parse(bodyText) as { branch: string; content: string };
  const branch = state.branches.get(payload.branch);

  if (!branch) {
    return jsonResponse({ message: "Branch not found" }, 404);
  }

  const decoded = Buffer.from(payload.content, "base64").toString("utf8");

  branch.files.set(filePath, decoded);
  branch.sha = shaFor(`${branch.sha}:${filePath}:${decoded}`);

  return jsonResponse(
    {
      content: { path: filePath, sha: shaFor(decoded) },
      commit: { sha: branch.sha },
    },
    200,
  );
}

function handlePullsSubpath(
  state: RepoGithubState,
  subpath: string,
  req: GithubRequest,
): Response {
  if (subpath === "pulls") {
    return handlePullCollection(state, req);
  }

  const singleMatch = /^pulls\/(\d+)$/.exec(subpath);

  if (singleMatch && req.method === "GET") {
    return readSinglePull(state, Number(singleMatch[1]));
  }

  return addPullLabels(state, subpath, req);
}

function handlePullCollection(
  state: RepoGithubState,
  req: GithubRequest,
): Response {
  if (req.method === "GET") {
    return listPulls(state, req.searchParams);
  }

  if (req.method === "POST") {
    return createPull(state, req.bodyText);
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

function readSinglePull(state: RepoGithubState, pullNumber: number): Response {
  const pull = state.pulls.find((entry) => entry.number === pullNumber);

  return pull
    ? jsonResponse(pullPayload(state.row, pull))
    : jsonResponse({ message: "Not Found" }, 404);
}

function listPulls(
  state: RepoGithubState,
  searchParams: URLSearchParams,
): Response {
  const requestedState = searchParams.get("state") ?? "open";
  const headFilter = searchParams.get("head");
  const matching = state.pulls.filter((pull) => {
    const matchesState =
      requestedState === "all" || pull.state === requestedState;
    const matchesHead =
      !headFilter || `${state.row.owner}:${pull.headBranch}` === headFilter;

    return matchesState && matchesHead;
  });

  return jsonResponse(matching.map((pull) => pullPayload(state.row, pull)));
}

function addPullLabels(
  state: RepoGithubState,
  subpath: string,
  req: GithubRequest,
): Response {
  const labelsMatch = /^issues\/(\d+)\/labels$/.exec(subpath);

  if (!labelsMatch || req.method !== "POST") {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  const pull = state.pulls.find(
    (entry) => entry.number === Number(labelsMatch[1]),
  );

  if (!pull) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  const body = JSON.parse(req.bodyText) as { labels: string[] };

  pull.labels.push(...body.labels);

  return jsonResponse(pull.labels.map((name) => ({ name })));
}

function createPull(state: RepoGithubState, bodyText: string): Response {
  const body = JSON.parse(bodyText) as {
    title: string;
    body: string;
    head: string;
    base: string;
  };
  const headBranch = state.branches.get(body.head);

  enforceTrue(
    headBranch !== undefined,
    Error,
    `missing head branch ${body.head}`,
  );

  const pull: PullRecord = {
    number: state.nextPrNumber++,
    title: body.title,
    body: body.body,
    headBranch: body.head,
    headSha: headBranch.sha,
    baseBranch: body.base,
    state: "open",
    mergedAt: null,
    labels: [],
  };

  state.pulls.push(pull);

  return jsonResponse(pullPayload(state.row, pull), 201);
}

function pullPayload(row: RepoRow, pull: PullRecord): Record<string, unknown> {
  return {
    number: pull.number,
    title: pull.title,
    body: pull.body,
    state: pull.state,
    merged: pull.mergedAt !== null,
    merged_at: pull.mergedAt,
    mergeable_state: "clean",
    user: { login: "lore[bot]" },
    head: { ref: pull.headBranch, sha: pull.headSha },
    base: { ref: pull.baseBranch },
    html_url: `https://github.com/${row.full_name}/pull/${pull.number}`,
    labels: pull.labels.map((name) => ({ name })),
  };
}

function findBranchBySha(
  state: RepoGithubState,
  sha: string,
): BranchState | undefined {
  for (const [name, branch] of state.branches.entries()) {
    if (!name.startsWith("__tree__") && branch.sha === sha) {
      return branch;
    }
  }

  return undefined;
}

function shaFor(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

async function readFetchRequest(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Promise<{ method: string; url: string; bodyText: string }> {
  if (input instanceof Request) {
    return {
      method: (init?.method ?? input.method).toUpperCase(),
      url: input.url,
      bodyText: await input.clone().text(),
    };
  }

  return readInitFetchRequest(input.toString(), init);
}

function readInitFetchRequest(
  url: string,
  init: RequestInit | undefined,
): { method: string; url: string; bodyText: string } {
  return {
    method: (init?.method ?? "GET").toUpperCase(),
    url,
    bodyText: typeof init?.body === "string" ? init.body : "",
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function branchAt(state: RepoGithubState, ref: string) {
  return (
    state.branches.get(ref) ??
    [...state.branches.values()].find((branch) => branch.sha === ref)
  );
}
