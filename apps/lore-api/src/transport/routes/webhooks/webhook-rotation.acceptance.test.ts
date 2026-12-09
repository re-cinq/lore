import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { upgradedStations } from "../../../work/repo/stations-ready.fixtures.js";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Pool } from "pg";
import { openApiArtifactPath } from "../../openapi/gen-openapi.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { useMirrorOwner } from "@re-cinq/lore-shared/floor/floor-client.js";
import { LEGACY_TOKEN } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";
import {
  isSealedSecret,
  openSecret,
  sealSecret,
} from "../../../outbound/secret-cipher.js";
import { REQUIRED_EVENTS } from "@re-cinq/lore-shared/webhook-status.js";

const WEBHOOK_URL = "https://lore-events.example.com/api/events";
const SHARED_SECRET = "shared-transition-secret";
const STATION_TOKEN = "station-rotation-token";
const FLOOR_URL = "https://floor.example.com";
const ENCRYPTION_KEY = randomBytes(32).toString("hex");
const FIXED_TIMESTAMP = "2026-11-25T10:00:00.000Z";

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

interface RepoRecord {
  id: string;
  owner: string;
  name: string;
  full_name: string;
  github_id: string;
  owner_id: string;
  default_branch: string;
  webhook_secret: string | null;
  webhook_moved: boolean;
  onboarded_at: string;
  onboarding_pr_url: string | null;
  onboarding_pr_merged: boolean;
  settings: Record<string, unknown>;
}

interface HookSnapshot {
  method: string;
  path: string;
  sentSecret: string | undefined;
  storedSecretBeforeGithubWrite: string | null;
  movedBeforeGithubWrite: boolean | null;
}

interface HookConfig {
  id: number;
  active: boolean;
  events: string[];
  config: { url: string; secret?: string };
}

interface GithubStubPlan {
  listStatus?: number;
  createStatus?: number;
  patchStatus?: number;
  pingStatus?: number;
  repoExistsOnGithub?: { id: number; ownerId: number; fullName: string };
  initialHooks?: HookConfig[];
}

describe("Idempotent per-repository webhook rotation and ping verification (FR-371 to FR-373, FR-375)", () => {
  beforeEach(() => {
    configureEnv();
    useMirrorOwner(async () => null);
  });

  afterEach(() => {
    useMirrorOwner(null);
    setPool(null as never);
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
  });

  it("stores an encrypted per-repository secret before changing GitHub, reuses it on retries, triggers a ping, accepts deliveries throughout, and marks the repository moved only after verifying a delivery signed with its own secret", async () => {
    const store = createStore([pendingRepo("r-acme", "acme/app", "101")]);
    const github = installGithubStub(store.repos, {
      listStatus: 422,
      patchStatus: 422,
      pingStatus: 500,
      initialHooks: [loreHook(7, SHARED_SECRET)],
    });
    const ctx: RotationTestCtx = {
      server: buildServer(() => store.pool),
      repo: store.repos[0],
      github,
    };

    const crash1 = await runEarlyCrashPhases(ctx);
    const crash2Summary = await runCrash2Phase(ctx, crash1);
    const moveSummary = await runMovePhase(ctx, crash1);

    expect(crash1.summary).toEqual({
      prePatchStatus: 500,
      githubWritesAfterPrePatch: 0,
      secretSealed: true,
      distinctFromShared: true,
      movedAfterPrePatch: false,
      sharedAfterPrePatchStatus: 202,
      ownAfterPrePatchStatus: 202,
      movedAfterPrePatchDeliveries: false,
      crash1Status: 500,
      secretReusedAcrossCrash1: true,
      movedAfterCrash1: false,
      sharedDuringCrash1Status: 202,
      ownDuringCrash1Status: 202,
      movedAfterCrash1Deliveries: false,
    });
    expect(crash2Summary).toEqual({
      crash2Status: 200,
      secretReusedAcrossCrash2: true,
      storedBeforePatch: true,
      sentPlaintextToPatch: true,
      movedAfterCrash2: false,
      sharedDuringCrash2Status: 202,
      ownDuringCrash2Status: 202,
      movedAfterCrash2Deliveries: false,
    });
    expect(moveSummary).toEqual({
      run3Status: 200,
      secretReusedAcrossRun3: true,
      pingRequested: true,
      sharedBeforePingStatus: 202,
      ownBeforePingStatus: 202,
      movedBeforePingDelivery: false,
      badPingStatus: 401,
      movedAfterBadPing: false,
      validPingStatus: 202,
      movedAfterValidPing: true,
      sharedAfterMoveStatus: 401,
      ownAfterMoveStatus: 202,
      run4Status: 200,
      secretUnchangedAfterMove: true,
      movedUnchangedAfterMove: true,
    });
  }, 20_000);

  it("stores an encrypted per-repository secret before onboarding creates the repository webhook on GitHub, leaving it unmoved until a signed delivery is verified", async () => {
    const store = createStore([]);
    const github = installGithubStub(store.repos, {
      patchStatus: 200,
      pingStatus: 204,
      repoExistsOnGithub: {
        id: 303,
        ownerId: 42,
        fullName: "acme/new-repo",
      },
      initialHooks: [],
    });
    const server = buildServer(() => store.pool);

    const onboardReply = await postOnboard(server, "acme/new-repo");
    const prePing = inspectOnboardWrite(
      onboardReply,
      store.repos,
      github.writes,
      "acme/new-repo",
    );
    const pingReply = await deliverPing(server, {
      repoId: 303,
      fullName: "acme/new-repo",
      secret: prePing.ownPlaintext,
      deliveryId: "d-onboard-ping",
    });

    expect({
      ...prePing.summary,
      pingRequested: github.pings.length === 1,
      pingDeliveryStatus: pingReply.statusCode,
      movedAfterPing: prePing.repo.webhook_moved,
    }).toEqual({
      onboardStatus: 200,
      hookCreatedOk: true,
      secretSealed: true,
      storedBeforeGithubCreate: true,
      sentPlaintextToCreate: true,
      distinctFromShared: true,
      movedBeforePing: false,
      pingRequested: true,
      pingDeliveryStatus: 202,
      movedAfterPing: true,
    });
  }, 15_000);

  it("creates no webhook inside POST /api/onboard for a first onboarding, and creates it with the repository's own stored secret when the stations ask POST /api/repos/{owner}/{repo}/onboarding/webhook, also while repository moves are off", async () => {
    delete process.env.LORE_REPOSITORY_MOVES;
    const store = createStore([]);
    const github = installGithubStub(store.repos, {
      pingStatus: 204,
      repoExistsOnGithub: { id: 808, ownerId: 42, fullName: "acme/first" },
      initialHooks: [],
    });
    const server = buildServer(() => store.pool);

    const queued = await server.inject({
      method: "POST",
      url: "/api/onboard",
      headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
      payload: { repo: "acme/first" },
    });
    const hookWritesInRequest = github.writes.length;
    const asked = await postOnboardingWebhook(
      server,
      "acme/first",
      STATION_TOKEN,
    );
    const repo = requireRepo(store.repos, "acme/first");
    const ownPlaintext = decryptStoredSecret(repo.webhook_secret);
    const createWrite = findHookWrite(
      github.writes,
      "POST",
      "/repos/acme/first/hooks",
    );

    expect({
      queuedStatus: queued.statusCode,
      webhookInAnswer: "webhook" in (queued.result as object),
      hookWritesInRequest,
      asked: [asked.statusCode, asked.result],
      storedBeforeGithubCreate: storedMatchesBeforeWrite(
        repo.webhook_secret,
        createWrite,
      ),
      sentPlaintextToCreate: sentMatchesPlaintext(ownPlaintext, createWrite),
      distinctFromShared: isDistinctSecret(ownPlaintext),
    }).toEqual({
      queuedStatus: 200,
      webhookInAnswer: false,
      hookWritesInRequest: 0,
      asked: [200, { ok: true, hookId: expect.any(Number), created: true }],
      storedBeforeGithubCreate: true,
      sentPlaintextToCreate: true,
      distinctFromShared: true,
    });
  }, 15_000);

  it("sets an onboarding's webhook on acme/after-rename, the name GitHub answers for the repository's id, with the secret of the row that still holds acme/before-rename, and writes nothing on the old name", async () => {
    const store = createStore([
      pendingRepo("r-renamed", "acme/before-rename", "909"),
    ]);
    const github = installGithubStub(store.repos, {
      pingStatus: 204,
      repoExistsOnGithub: {
        id: 909,
        ownerId: 42,
        fullName: "acme/after-rename",
      },
      initialHooks: [],
    });
    const server = buildServer(() => store.pool);

    const asked = await postOnboardingWebhook(
      server,
      "acme/before-rename",
      STATION_TOKEN,
      { github_repo: "acme/after-rename" },
    );
    const row = requireRepo(store.repos, "acme/before-rename");
    const createWrite = findHookWrite(
      github.writes,
      "POST",
      "/repos/acme/after-rename/hooks",
    );

    expect({
      asked: [asked.statusCode, asked.result],
      rows: store.repos.map((repo) => repo.full_name),
      writtenOn: [...new Set(github.writes.map((write) => write.path))],
      signedWithTheRowsSecret: sentMatchesPlaintext(
        decryptStoredSecret(row.webhook_secret),
        createWrite,
      ),
    }).toEqual({
      asked: [200, { ok: true, hookId: expect.any(Number), created: true }],
      rows: ["acme/before-rename"],
      writtenOn: ["/repos/acme/after-rename/hooks"],
      signedWithTheRowsSecret: true,
    });
  }, 15_000);

  it("refuses with 409 to set an onboarding's webhook on acme/other, a name GitHub answers with another id than the row of acme/app holds, and writes nothing to GitHub", async () => {
    const store = createStore([pendingRepo("r-app", "acme/app", "909")]);
    const github = installGithubStub(store.repos, {
      repoExistsOnGithub: { id: 910, ownerId: 42, fullName: "acme/other" },
      initialHooks: [],
    });
    const server = buildServer(() => store.pool);

    const asked = await postOnboardingWebhook(
      server,
      "acme/app",
      STATION_TOKEN,
      {
        github_repo: "acme/other",
      },
    );

    expect({
      status: asked.statusCode,
      answer: asked.result,
      githubWrites: github.writes.length,
      secretStored: requireRepo(store.repos, "acme/app").webhook_secret,
    }).toEqual({
      status: 409,
      answer: {
        error:
          "acme/other is GitHub repository 910, and the row of acme/app holds repository 909",
      },
      githubWrites: 0,
      secretStored: null,
    });
  }, 15_000);

  it("refuses with 409 to set an onboarding's webhook when no github_repo is sent and GitHub answers the stored name acme/app with another id than its row holds, and writes nothing to GitHub", async () => {
    const store = createStore([pendingRepo("r-app", "acme/app", "909")]);
    const github = installGithubStub(store.repos, {
      repoExistsOnGithub: { id: 910, ownerId: 42, fullName: "acme/app" },
      initialHooks: [],
    });
    const server = buildServer(() => store.pool);
    const asked = await postOnboardingWebhook(
      server,
      "acme/app",
      STATION_TOKEN,
    );

    expect({
      status: asked.statusCode,
      answer: asked.result,
      githubWrites: github.writes.length,
      secretStored: requireRepo(store.repos, "acme/app").webhook_secret,
    }).toEqual({
      status: 409,
      answer: {
        error:
          "acme/app is GitHub repository 910, and the row of acme/app holds repository 909",
      },
      githubWrites: 0,
      secretStored: null,
    });
  }, 15_000);

  it("refuses with 409, writing nothing to GitHub and nothing to the row, the onboarding webhook and onboarding validate routes asked for Acme/App when GitHub answers acme/app, the name the row holds, with another id than the row's", async () => {
    const store = createStore([pendingRepo("r-app", "acme/app", "909")]);
    const github = installGithubStub(store.repos, {
      repoExistsOnGithub: { id: 910, ownerId: 42, fullName: "acme/app" },
      initialHooks: [],
    });
    const server = buildServer(() => store.pool);
    const answers = [];

    for (const [route, payload] of [
      ["webhook", undefined],
      ["validate", { ingest: { started: [], gaps: [] } }],
    ] as const) {
      const answer = await server.inject({
        method: "POST",
        url: `/api/repos/Acme/App/onboarding/${route}`,
        headers: { authorization: `Bearer ${STATION_TOKEN}` },
        ...(payload ? { payload } : {}),
      });

      answers.push([answer.statusCode, answer.result]);
    }
    const row = requireRepo(store.repos, "acme/app");
    const refusal = {
      error:
        "acme/app is GitHub repository 910, and the row of acme/app holds repository 909",
    };

    expect({
      answers,
      githubWrites: github.writes.length,
      row: [row.webhook_secret, row.settings],
    }).toEqual({
      answers: [
        [409, refusal],
        [409, refusal],
      ],
      githubWrites: 0,
      row: [null, {}],
    });
  }, 15_000);

  it("sets the webhook of the onboarding webhook route asked for Acme/App on acme/app, the name the row holds, once GitHub answers that name with the row's id", async () => {
    const store = createStore([pendingRepo("r-app", "acme/app", "909")]);
    const github = installGithubStub(store.repos, {
      pingStatus: 204,
      repoExistsOnGithub: { id: 909, ownerId: 42, fullName: "acme/app" },
      initialHooks: [],
    });
    const server = buildServer(() => store.pool);
    const asked = await postOnboardingWebhook(
      server,
      "Acme/App",
      STATION_TOKEN,
    );

    expect({
      status: asked.statusCode,
      writtenOn: [...new Set(github.writes.map((write) => write.path))],
      secretKept: requireRepo(store.repos, "acme/app").webhook_secret !== null,
    }).toEqual({
      status: 200,
      writtenOn: ["/repos/acme/app/hooks"],
      secretKept: true,
    });
  }, 15_000);

  it("answers 200 with the reason when the webhook of an onboarding could not be set, so the station can report it", async () => {
    const store = createStore([]);

    installGithubStub(store.repos, {
      createStatus: 502,
      repoExistsOnGithub: { id: 809, ownerId: 42, fullName: "acme/refused" },
      initialHooks: [],
    });
    const server = buildServer(() => store.pool);

    await server.inject({
      method: "POST",
      url: "/api/onboard",
      headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
      payload: { repo: "acme/refused" },
    });
    const asked = await postOnboardingWebhook(
      server,
      "acme/refused",
      STATION_TOKEN,
    );

    expect([asked.statusCode, asked.result]).toEqual([
      200,
      { ok: false, reason: "ensure_failed", detail: expect.any(String) },
    ]);
  }, 15_000);

  it("sets no webhook with the shared secret and calls GitHub for nothing when the onboarding webhook is asked for on a deployment with no encryption key", async () => {
    delete process.env.LORE_USER_TOKEN_ENCRYPTION_KEY;
    const store = createStore([pendingRepo("r-acme", "acme/app", "101")]);
    const github = installGithubStub(store.repos, {
      repoExistsOnGithub: { id: 101, ownerId: 42, fullName: "acme/app" },
      initialHooks: [],
    });
    const server = buildServer(() => store.pool);

    const asked = await postOnboardingWebhook(
      server,
      "acme/app",
      STATION_TOKEN,
    );

    expect({
      asked: [asked.statusCode, asked.result],
      githubCalls: github.writes.length + github.pings.length,
      stored: store.repos[0].webhook_secret,
    }).toEqual({
      asked: [
        200,
        {
          ok: false,
          reason: "secret_not_configured",
          detail:
            "acme/app got no webhook: this deployment has no LORE_USER_TOKEN_ENCRYPTION_KEY to seal the repository's own secret with",
        },
      ],
      githubCalls: 0,
      stored: null,
    });
  });

  it("sets no webhook with the shared secret and calls GitHub for nothing when the onboarding webhook is asked for a repository with no row", async () => {
    const store = createStore([]);
    const github = installGithubStub(store.repos, { initialHooks: [] });
    const server = buildServer(() => store.pool);

    const asked = await postOnboardingWebhook(
      server,
      "acme/unknown",
      STATION_TOKEN,
    );

    expect({
      asked: [asked.statusCode, asked.result],
      githubCalls: github.writes.length + github.pings.length,
    }).toEqual({
      asked: [
        200,
        {
          ok: false,
          reason: "secret_not_configured",
          detail:
            "acme/unknown got no webhook: it has no row to keep a secret of its own in",
        },
      ],
      githubCalls: 0,
    });
  });

  it("sets no webhook with the shared secret and calls GitHub for nothing when the repository's stored secret cannot be opened", async () => {
    const unopenable = sealSecret(
      "sealed-under-another-key",
      randomBytes(32).toString("hex"),
    );
    const store = createStore([
      {
        ...pendingRepo("r-acme", "acme/app", "101"),
        webhook_secret: unopenable,
      },
    ]);
    const github = installGithubStub(store.repos, {
      repoExistsOnGithub: { id: 101, ownerId: 42, fullName: "acme/app" },
      initialHooks: [],
    });
    const server = buildServer(() => store.pool);

    const asked = await postOnboardingWebhook(
      server,
      "acme/app",
      STATION_TOKEN,
    );

    expect({
      status: asked.statusCode,
      answer: asked.result,
      githubCalls: github.writes.length + github.pings.length,
      stored: store.repos[0].webhook_secret,
    }).toEqual({
      status: 200,
      answer: {
        ok: false,
        reason: "ensure_failed",
        detail: expect.any(String),
      },
      githubCalls: 0,
      stored: unopenable,
    });
  });

  it("publishes the request body of POST /api/repos/{owner}/{repo}/onboarding/webhook as not required and carrying github_repo, and still serves a request with no body", async () => {
    const store = createStore([pendingRepo("r-bare", "acme/bare", "811")]);

    installGithubStub(store.repos, {
      pingStatus: 204,
      repoExistsOnGithub: { id: 811, ownerId: 42, fullName: "acme/bare" },
      initialHooks: [],
    });
    const server = buildServer(() => store.pool);
    const contract = JSON.parse(readFileSync(openApiArtifactPath(), "utf8"));
    const body =
      contract.paths["/api/repos/{owner}/{repo}/onboarding/webhook"].post
        .requestBody;
    const bare = await postOnboardingWebhook(
      server,
      "acme/bare",
      STATION_TOKEN,
    );

    expect({
      required: body.required,
      properties: Object.keys(
        body.content["application/json"].schema.properties,
      ),
      bare: bare.statusCode,
    }).toEqual({ required: false, properties: ["github_repo"], bare: 200 });
  }, 15_000);

  it("publishes the 409 the onboarding webhook and onboarding validate routes answer when GitHub gives the name another repository id than the row holds", () => {
    const contract = JSON.parse(readFileSync(openApiArtifactPath(), "utf8"));
    const declared = ["webhook", "validate"].map((route) =>
      Object.keys(
        contract.paths[`/api/repos/{owner}/{repo}/onboarding/${route}`].post
          .responses,
      ).includes("409"),
    );

    expect(declared).toEqual([true, true]);
  });

  it("refuses POST /api/repos/{owner}/{repo}/onboarding/webhook with 401 for a caller with no credential or a made-up one, writing nothing to GitHub", async () => {
    const store = createStore([pendingRepo("r-anon", "acme/anon", "810")]);
    const github = installGithubStub(store.repos, { initialHooks: [] });
    const server = buildServer(() => store.pool);

    const anonymous = await server.inject({
      method: "POST",
      url: "/api/repos/acme/anon/onboarding/webhook",
    });
    const madeUp = await postOnboardingWebhook(server, "acme/anon", "made-up");

    expect({
      statuses: [anonymous.statusCode, madeUp.statusCode],
      githubWrites: github.writes.length,
      secretStored: store.repos[0].webhook_secret,
    }).toEqual({ statuses: [401, 401], githubWrites: 0, secretStored: null });
  });

  it("finishes an onboarding webhook move interrupted before hook listing, on hook creation failure, or on ping failure on the next ensure run without refusing shared or own-secret deliveries in between", async () => {
    const preListSummary = await runInterruptedOnboardCase({
      repoId: 505,
      fullName: "acme/onboard-pre-list",
      onboardPlan: { listStatus: 422 },
    });
    const createFailSummary = await runInterruptedOnboardCase({
      repoId: 506,
      fullName: "acme/onboard-create-fail",
      onboardPlan: { createStatus: 502 },
    });
    const pingFailSummary = await runInterruptedOnboardCase({
      repoId: 507,
      fullName: "acme/onboard-ping-fail",
      onboardPlan: { createStatus: 201, pingStatus: 500 },
    });

    expect(preListSummary).toEqual({
      onboardStatus: 200,
      webhookOkOnOnboard: false,
      githubWritesOnOnboard: 0,
      secretSealed: true,
      movedAfterOnboard: false,
      sharedInBetweenStatus: 202,
      ownInBetweenStatus: 202,
      movedAfterInBetweenDeliveries: false,
      ensureStatus: 200,
      secretReusedOnEnsure: true,
      pingRequestedOnEnsure: true,
      pingDeliveryStatus: 202,
      movedAfterPing: true,
    });
    expect(createFailSummary).toEqual({
      onboardStatus: 200,
      webhookOkOnOnboard: false,
      githubWritesOnOnboard: 1,
      secretSealed: true,
      movedAfterOnboard: false,
      sharedInBetweenStatus: 202,
      ownInBetweenStatus: 202,
      movedAfterInBetweenDeliveries: false,
      ensureStatus: 200,
      secretReusedOnEnsure: true,
      pingRequestedOnEnsure: true,
      pingDeliveryStatus: 202,
      movedAfterPing: true,
    });
    expect(pingFailSummary).toEqual({
      onboardStatus: 200,
      webhookOkOnOnboard: true,
      githubWritesOnOnboard: 1,
      secretSealed: true,
      movedAfterOnboard: false,
      sharedInBetweenStatus: 202,
      ownInBetweenStatus: 202,
      movedAfterInBetweenDeliveries: false,
      ensureStatus: 200,
      secretReusedOnEnsure: true,
      pingRequestedOnEnsure: true,
      pingDeliveryStatus: 202,
      movedAfterPing: true,
    });
  }, 20_000);

  it("ensures and pings a repository webhook with its own encrypted secret even when LORE_WEBHOOK_SECRET is unset", async () => {
    delete process.env.LORE_WEBHOOK_SECRET;
    const store = createStore([pendingRepo("r-unset", "acme/solo", "404")]);
    const github = installGithubStub(store.repos, {
      patchStatus: 200,
      pingStatus: 204,
      initialHooks: [loreHook(11, "old-secret")],
    });
    const server = buildServer(() => store.pool);

    const ensureReply = await ensureWebhook(server, "acme/solo", STATION_TOKEN);
    const repo = store.repos[0];
    const ownPlaintext = decryptStoredSecret(repo.webhook_secret);
    const patchWrite = findHookWrite(
      github.writes,
      "PATCH",
      "/repos/acme/solo/hooks/11",
    );
    const pingReply = await deliverPing(server, {
      repoId: 404,
      fullName: "acme/solo",
      secret: ownPlaintext,
      deliveryId: "d-solo-ping",
    });

    expect({
      ensureStatus: ensureReply.statusCode,
      secretSealed: isSealedRepoSecret(repo.webhook_secret),
      sentPlaintextToPatch: sentMatchesPlaintext(ownPlaintext, patchWrite),
      pingRequested: github.pings.length === 1,
      pingDeliveryStatus: pingReply.statusCode,
      movedAfterPing: repo.webhook_moved,
    }).toEqual({
      ensureStatus: 200,
      secretSealed: true,
      sentPlaintextToPatch: true,
      pingRequested: true,
      pingDeliveryStatus: 202,
      movedAfterPing: true,
    });
  });
});

interface RotationTestCtx {
  server: ReturnType<typeof buildServer>;
  repo: RepoRecord;
  github: ReturnType<typeof installGithubStub>;
}

interface EarlyCrashOutcome {
  secretAfterCrash1: string | null;
  ownPlaintext: string;
  summary: {
    prePatchStatus: number;
    githubWritesAfterPrePatch: number;
    secretSealed: boolean;
    distinctFromShared: boolean;
    movedAfterPrePatch: boolean;
    sharedAfterPrePatchStatus: number;
    ownAfterPrePatchStatus: number;
    movedAfterPrePatchDeliveries: boolean;
    crash1Status: number;
    secretReusedAcrossCrash1: boolean;
    movedAfterCrash1: boolean;
    sharedDuringCrash1Status: number;
    ownDuringCrash1Status: number;
    movedAfterCrash1Deliveries: boolean;
  };
}

async function runEarlyCrashPhases(
  ctx: RotationTestCtx,
): Promise<EarlyCrashOutcome> {
  const prePatch = await runPrePatchPhase(ctx);

  ctx.github.setPlan({ listStatus: 200, patchStatus: 422, pingStatus: 500 });
  const crash1Ensure = await ensureWebhook(
    ctx.server,
    "acme/app",
    STATION_TOKEN,
  );
  const secretAfterCrash1 = ctx.repo.webhook_secret;
  const movedAfterCrash1 = ctx.repo.webhook_moved;
  const crash1Deliveries = await deliverBothSecrets(ctx.server, {
    repoId: 101,
    fullName: "acme/app",
    ownSecret: prePatch.ownPlaintext,
    prefix: "d-crash-1",
  });

  return {
    secretAfterCrash1,
    ownPlaintext: prePatch.ownPlaintext,
    summary: {
      ...prePatch.summary,
      crash1Status: crash1Ensure.statusCode,
      secretReusedAcrossCrash1:
        secretAfterCrash1 === prePatch.secretAfterPrePatch,
      movedAfterCrash1,
      sharedDuringCrash1Status: crash1Deliveries.sharedStatus,
      ownDuringCrash1Status: crash1Deliveries.ownStatus,
      movedAfterCrash1Deliveries: ctx.repo.webhook_moved,
    },
  };
}

async function runPrePatchPhase(ctx: RotationTestCtx) {
  const prePatchEnsure = await ensureWebhook(
    ctx.server,
    "acme/app",
    STATION_TOKEN,
  );
  const secretAfterPrePatch = ctx.repo.webhook_secret;
  const ownPlaintext = decryptStoredSecret(secretAfterPrePatch);
  const movedAfterPrePatch = ctx.repo.webhook_moved;
  const githubWritesAfterPrePatch = ctx.github.writes.length;
  const prePatchDeliveries = await deliverBothSecrets(ctx.server, {
    repoId: 101,
    fullName: "acme/app",
    ownSecret: ownPlaintext,
    prefix: "d-pre-patch",
  });

  return {
    secretAfterPrePatch,
    ownPlaintext,
    summary: {
      prePatchStatus: prePatchEnsure.statusCode,
      githubWritesAfterPrePatch,
      secretSealed: isSealedRepoSecret(secretAfterPrePatch),
      distinctFromShared: isDistinctSecret(ownPlaintext),
      movedAfterPrePatch,
      sharedAfterPrePatchStatus: prePatchDeliveries.sharedStatus,
      ownAfterPrePatchStatus: prePatchDeliveries.ownStatus,
      movedAfterPrePatchDeliveries: ctx.repo.webhook_moved,
    },
  };
}

async function runCrash2Phase(ctx: RotationTestCtx, crash1: EarlyCrashOutcome) {
  ctx.github.setPlan({ listStatus: 200, patchStatus: 200, pingStatus: 500 });
  const crash2Ensure = await ensureWebhook(
    ctx.server,
    "acme/app",
    STATION_TOKEN,
  );
  const secretAfterCrash2 = ctx.repo.webhook_secret;
  const movedAfterCrash2 = ctx.repo.webhook_moved;
  const crash2Deliveries = await deliverBothSecrets(ctx.server, {
    repoId: 101,
    fullName: "acme/app",
    ownSecret: crash1.ownPlaintext,
    prefix: "d-crash-2",
  });
  const patchWrite = findHookWrite(
    ctx.github.writes,
    "PATCH",
    "/repos/acme/app/hooks/7",
  );

  return {
    crash2Status: crash2Ensure.statusCode,
    secretReusedAcrossCrash2: secretAfterCrash2 === crash1.secretAfterCrash1,
    storedBeforePatch: storedMatchesBeforeWrite(
      crash1.secretAfterCrash1,
      patchWrite,
    ),
    sentPlaintextToPatch: sentMatchesPlaintext(crash1.ownPlaintext, patchWrite),
    movedAfterCrash2,
    sharedDuringCrash2Status: crash2Deliveries.sharedStatus,
    ownDuringCrash2Status: crash2Deliveries.ownStatus,
    movedAfterCrash2Deliveries: ctx.repo.webhook_moved,
  };
}

async function runMovePhase(ctx: RotationTestCtx, crash1: EarlyCrashOutcome) {
  const pingGate = await verifyPingGatesMove(ctx, crash1);
  const sharedAfterMove = await deliverPullRequest(ctx.server, {
    repoId: 101,
    fullName: "acme/app",
    secret: SHARED_SECRET,
    deliveryId: "d-after-move-shared",
  });
  const ownAfterMove = await deliverPullRequest(ctx.server, {
    repoId: 101,
    fullName: "acme/app",
    secret: crash1.ownPlaintext,
    deliveryId: "d-after-move-own",
  });
  const run4Ensure = await ensureWebhook(ctx.server, "acme/app", STATION_TOKEN);

  return {
    ...pingGate,
    sharedAfterMoveStatus: sharedAfterMove.statusCode,
    ownAfterMoveStatus: ownAfterMove.statusCode,
    run4Status: run4Ensure.statusCode,
    secretUnchangedAfterMove:
      ctx.repo.webhook_secret === crash1.secretAfterCrash1,
    movedUnchangedAfterMove: ctx.repo.webhook_moved,
  };
}

async function verifyPingGatesMove(
  ctx: RotationTestCtx,
  crash1: EarlyCrashOutcome,
) {
  ctx.github.setPlan({ listStatus: 200, patchStatus: 200, pingStatus: 204 });
  const run3Ensure = await ensureWebhook(ctx.server, "acme/app", STATION_TOKEN);
  const beforePingDeliveries = await deliverBothSecrets(ctx.server, {
    repoId: 101,
    fullName: "acme/app",
    ownSecret: crash1.ownPlaintext,
    prefix: "d-before-ping",
  });
  const preDelivery = {
    run3Status: run3Ensure.statusCode,
    secretReusedAcrossRun3:
      ctx.repo.webhook_secret === crash1.secretAfterCrash1,
    pingRequested: ctx.github.pings.length >= 1,
    sharedBeforePingStatus: beforePingDeliveries.sharedStatus,
    ownBeforePingStatus: beforePingDeliveries.ownStatus,
    movedBeforePingDelivery: ctx.repo.webhook_moved,
  };
  const badPing = await deliverPing(ctx.server, {
    repoId: 101,
    fullName: "acme/app",
    secret: "wrong-secret",
    deliveryId: "d-bad-ping",
  });
  const movedAfterBadPing = ctx.repo.webhook_moved;
  const validPing = await deliverPing(ctx.server, {
    repoId: 101,
    fullName: "acme/app",
    secret: crash1.ownPlaintext,
    deliveryId: "d-valid-ping",
  });

  return {
    ...preDelivery,
    badPingStatus: badPing.statusCode,
    movedAfterBadPing,
    validPingStatus: validPing.statusCode,
    movedAfterValidPing: ctx.repo.webhook_moved,
  };
}

interface InterruptedOnboardSpec {
  repoId: number;
  fullName: string;
  onboardPlan: Pick<
    GithubStubPlan,
    "listStatus" | "createStatus" | "pingStatus"
  >;
}

async function runInterruptedOnboardCase(spec: InterruptedOnboardSpec) {
  const started = await startInterruptedOnboard(spec);
  const inBetween = await deliverBothSecrets(started.server, {
    repoId: spec.repoId,
    fullName: spec.fullName,
    ownSecret: started.ownPlaintext,
    prefix: `d-${spec.repoId}-between`,
  });
  const movedAfterInBetweenDeliveries = started.repo.webhook_moved;
  const finishSummary = await finishInterruptedOnboardMove({
    server: started.server,
    github: started.github,
    repo: started.repo,
    spec,
    secretOnOnboard: started.secretOnOnboard,
    ownPlaintext: started.ownPlaintext,
  });

  return {
    ...started.summary,
    sharedInBetweenStatus: inBetween.sharedStatus,
    ownInBetweenStatus: inBetween.ownStatus,
    movedAfterInBetweenDeliveries,
    ...finishSummary,
  };
}

async function startInterruptedOnboard(spec: InterruptedOnboardSpec) {
  const store = createStore([]);
  const github = installGithubStub(store.repos, {
    ...spec.onboardPlan,
    repoExistsOnGithub: {
      id: spec.repoId,
      ownerId: 42,
      fullName: spec.fullName,
    },
    initialHooks: [],
  });
  const server = buildServer(() => store.pool);
  const onboardReply = await postOnboard(server, spec.fullName);
  const repo = requireRepo(store.repos, spec.fullName);
  const secretOnOnboard = repo.webhook_secret;

  return {
    server,
    github,
    repo,
    secretOnOnboard,
    ownPlaintext: decryptStoredSecret(secretOnOnboard),
    summary: {
      onboardStatus: onboardReply.statusCode,
      webhookOkOnOnboard: onboardWebhookOk(onboardReply.result),
      githubWritesOnOnboard: github.writes.length,
      secretSealed: isSealedRepoSecret(secretOnOnboard),
      movedAfterOnboard: repo.webhook_moved,
    },
  };
}

interface FinishOnboardMoveCtx {
  server: ReturnType<typeof buildServer>;
  github: ReturnType<typeof installGithubStub>;
  repo: RepoRecord;
  spec: InterruptedOnboardSpec;
  secretOnOnboard: string | null;
  ownPlaintext: string;
}

async function finishInterruptedOnboardMove(ctx: FinishOnboardMoveCtx) {
  const pingsBeforeEnsure = ctx.github.pings.length;

  ctx.github.setPlan({
    listStatus: 200,
    createStatus: 201,
    patchStatus: 200,
    pingStatus: 204,
  });
  const ensureReply = await ensureWebhook(
    ctx.server,
    ctx.spec.fullName,
    STATION_TOKEN,
  );
  const secretReusedOnEnsure = ctx.repo.webhook_secret === ctx.secretOnOnboard;
  const pingRequestedOnEnsure = ctx.github.pings.length > pingsBeforeEnsure;
  const pingReply = await deliverPing(ctx.server, {
    repoId: ctx.spec.repoId,
    fullName: ctx.spec.fullName,
    secret: ctx.ownPlaintext,
    deliveryId: `d-${ctx.spec.repoId}-ping`,
  });

  return {
    ensureStatus: ensureReply.statusCode,
    secretReusedOnEnsure,
    pingRequestedOnEnsure,
    pingDeliveryStatus: pingReply.statusCode,
    movedAfterPing: ctx.repo.webhook_moved,
  };
}

async function deliverBothSecrets(
  server: ReturnType<typeof buildServer>,
  target: {
    repoId: number;
    fullName: string;
    ownSecret: string;
    prefix: string;
  },
) {
  const sharedReply = await deliverPullRequest(server, {
    repoId: target.repoId,
    fullName: target.fullName,
    secret: SHARED_SECRET,
    deliveryId: `${target.prefix}-shared`,
  });
  const ownReply = await deliverPullRequest(server, {
    repoId: target.repoId,
    fullName: target.fullName,
    secret: target.ownSecret,
    deliveryId: `${target.prefix}-own`,
  });

  return {
    sharedStatus: sharedReply.statusCode,
    ownStatus: ownReply.statusCode,
  };
}

async function postOnboard(
  server: ReturnType<typeof buildServer>,
  repo: string,
) {
  const queued = await server.inject({
    method: "POST",
    url: "/api/onboard",
    headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
    payload: { repo },
  });
  const webhook = await postOnboardingWebhook(server, repo, STATION_TOKEN);

  return {
    statusCode: queued.statusCode,
    result: { ...(queued.result as object), webhook: webhook.result },
  };
}

function postOnboardingWebhook(
  server: ReturnType<typeof buildServer>,
  repo: string,
  token: string,
  payload?: { github_repo: string },
) {
  return server.inject({
    method: "POST",
    url: `/api/repos/${repo}/onboarding/webhook`,
    headers: { authorization: `Bearer ${token}` },
    ...(payload ? { payload } : {}),
  });
}

function inspectOnboardWrite(
  onboardReply: { statusCode: number; result: unknown },
  repos: RepoRecord[],
  writes: HookSnapshot[],
  fullName: string,
) {
  const repo = requireRepo(repos, fullName);
  const createWrite = findHookWrite(writes, "POST", `/repos/${fullName}/hooks`);
  const ownPlaintext = decryptStoredSecret(repo.webhook_secret);

  return {
    repo,
    ownPlaintext,
    summary: {
      onboardStatus: onboardReply.statusCode,
      hookCreatedOk: onboardWebhookOk(onboardReply.result),
      secretSealed: isSealedRepoSecret(repo.webhook_secret),
      storedBeforeGithubCreate: storedMatchesBeforeWrite(
        repo.webhook_secret,
        createWrite,
      ),
      sentPlaintextToCreate: sentMatchesPlaintext(ownPlaintext, createWrite),
      distinctFromShared: isDistinctSecret(ownPlaintext),
      movedBeforePing: repo.webhook_moved,
    },
  };
}

function onboardWebhookOk(result: unknown): boolean | undefined {
  const typed = result as { webhook?: { ok?: boolean } } | undefined;

  return typed?.webhook?.ok;
}

function requireRepo(repos: RepoRecord[], fullName: string): RepoRecord {
  const found = repos.find((entry) => entry.full_name === fullName);

  enforceTrue(found, Error, `expected repo ${fullName}`);

  return found;
}

function findHookWrite(
  writes: HookSnapshot[],
  method: string,
  path: string,
): HookSnapshot | undefined {
  return writes.find((write) => write.method === method && write.path === path);
}

function isSealedRepoSecret(secret: string | null): boolean {
  return Boolean(secret && isSealedSecret(secret));
}

function isDistinctSecret(plaintext: string): boolean {
  return plaintext !== "" && plaintext !== SHARED_SECRET;
}

function storedMatchesBeforeWrite(
  expectedSealed: string | null,
  write: HookSnapshot | undefined,
): boolean {
  return (
    Boolean(expectedSealed) &&
    write?.storedSecretBeforeGithubWrite === expectedSealed
  );
}

function sentMatchesPlaintext(
  ownPlaintext: string,
  write: HookSnapshot | undefined,
): boolean {
  return ownPlaintext !== "" && write?.sentSecret === ownPlaintext;
}

function configureEnv(): void {
  delete process.env.LORE_DGRAPH_HTTP;
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_APP_PRIVATE_KEY;
  delete process.env.GITHUB_APP_INSTALLATION_ID;
  process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  process.env.LORE_STATION_TOKEN = STATION_TOKEN;
  process.env.LORE_WEBHOOK_URL = WEBHOOK_URL;
  process.env.LORE_REPOSITORY_MOVES = "true";
  process.env.LORE_WEBHOOK_SECRET = SHARED_SECRET;
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.GITHUB_TOKEN = "ghp_test_rotation";
}

function pendingRepo(
  id: string,
  fullName: string,
  githubId: string,
): RepoRecord {
  const [owner, name] = fullName.split("/");

  return {
    id,
    owner,
    name,
    full_name: fullName,
    github_id: githubId,
    owner_id: "42",
    default_branch: "main",
    webhook_secret: null,
    webhook_moved: false,
    onboarded_at: FIXED_TIMESTAMP,
    onboarding_pr_url: null,
    onboarding_pr_merged: false,
    settings: {},
  };
}

function loreHook(id: number, secret: string): HookConfig {
  return {
    id,
    active: true,
    events: [...REQUIRED_EVENTS],
    config: { url: WEBHOOK_URL, secret },
  };
}

function decryptStoredSecret(sealed: string | null): string {
  return sealed ? openSecret(sealed, ENCRYPTION_KEY, "webhook secret") : "";
}

function ensureWebhook(
  server: ReturnType<typeof buildServer>,
  repo: string,
  token: string,
) {
  return server.inject({
    method: "POST",
    url: `/api/repos/${repo}/webhook/ensure`,
    headers: { authorization: `Bearer ${token}` },
  });
}

interface DeliverySpec {
  repoId: number;
  fullName: string;
  secret: string;
  deliveryId: string;
}

function deliverPullRequest(
  server: ReturnType<typeof buildServer>,
  delivery: DeliverySpec,
) {
  const body = JSON.stringify({
    action: "closed",
    pull_request: { number: 7, merged: true },
    repository: { id: delivery.repoId, full_name: delivery.fullName },
  });

  return server.inject({
    method: "POST",
    url: "/api/webhook/github",
    headers: {
      "x-hub-signature-256": signPayload(body, delivery.secret),
      "x-github-event": "pull_request",
      "x-github-delivery": delivery.deliveryId,
    },
    payload: body,
  });
}

function deliverPing(
  server: ReturnType<typeof buildServer>,
  delivery: DeliverySpec,
) {
  const body = JSON.stringify({
    zen: "Keep it logically awesome.",
    hook_id: 7,
    repository: { id: delivery.repoId, full_name: delivery.fullName },
  });

  return server.inject({
    method: "POST",
    url: "/api/webhook/github",
    headers: {
      "x-hub-signature-256": signPayload(body, delivery.secret),
      "x-github-event": "ping",
      "x-github-delivery": delivery.deliveryId,
    },
    payload: body,
  });
}

function signPayload(body: string, secret: string): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

function createStore(initialRepos: RepoRecord[]) {
  const repos = [...initialRepos];
  const eventInserts: unknown[][] = [];
  const query = (sql: unknown, params: unknown[] = []) =>
    Promise.resolve(runSql(repos, eventInserts, String(sql), params));
  const pool = {
    query,
    connect: () => Promise.resolve({ query, release: () => {} }),
  } as unknown as Pool;

  setPool(pool);

  return { pool, repos, eventInserts };
}

function runSql(
  repos: RepoRecord[],
  eventInserts: unknown[][],
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  const stations = upgradedStations(sql);

  if (stations) {
    return stations;
  }

  if (isTransactionControl(sql)) {
    return { rows: [], rowCount: 0 };
  }

  if (sql.includes("INSERT INTO pipeline.events")) {
    eventInserts.push(params);

    return { rows: [], rowCount: 1 };
  }

  if (sql.includes("pipeline.tasks")) {
    return handleTaskSql(sql);
  }

  if (sql.includes("lore.repos")) {
    return handleReposSql(repos, sql, params);
  }

  return { rows: [], rowCount: 0 };
}

function isTransactionControl(sql: string): boolean {
  const trimmed = sql.trim().toUpperCase();
  const txVerbs = new Set(["BEGIN", "COMMIT", "ROLLBACK"]);

  return txVerbs.has(trimmed) || sql.includes("pg_advisory_xact_lock");
}

function handleTaskSql(sql: string) {
  if (sql.includes("INSERT INTO pipeline.tasks")) {
    return {
      rows: [
        {
          id: "task-onboard-1",
          task_type: "onboard",
          status: "pending",
          priority: "normal",
          created_at: FIXED_TIMESTAMP,
        },
      ],
      rowCount: 1,
    };
  }

  if (sql.includes("UPDATE pipeline.tasks")) {
    return { rows: [{ id: "task-onboard-1" }], rowCount: 1 };
  }

  return { rows: [], rowCount: 0 };
}

function handleReposSql(
  repos: RepoRecord[],
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  if (sql.includes("INSERT INTO lore.repos")) {
    return insertRepoRow(repos, params);
  }

  if (/^\s*UPDATE\s+lore\.repos\b/i.test(sql)) {
    return updateRepoRows(repos, sql, params);
  }

  return selectRepoRows(repos, sql, params);
}

function insertRepoRow(repos: RepoRecord[], params: unknown[]) {
  const fullName = String(params[2]);
  const existing = repos.find(
    (repo) => repo.full_name.toLowerCase() === fullName.toLowerCase(),
  );

  if (existing) {
    return { rows: [{ id: existing.id }], rowCount: 1 };
  }

  const created: RepoRecord = {
    id: randomUUID(),
    owner: String(params[0]),
    name: String(params[1]),
    full_name: fullName,
    github_id: String(params[3] ?? ""),
    owner_id: String(params[4] ?? ""),
    default_branch: String(params[5] ?? "main"),
    webhook_secret: null,
    webhook_moved: false,
    onboarded_at: FIXED_TIMESTAMP,
    onboarding_pr_url: null,
    onboarding_pr_merged: false,
    settings: {},
  };

  repos.push(created);

  return { rows: [{ id: created.id }], rowCount: 1 };
}

function updateRepoRows(repos: RepoRecord[], sql: string, params: unknown[]) {
  const targets = matchWhereRepos(repos, sql, params);
  const updated: Array<Record<string, unknown>> = [];

  for (const repo of targets) {
    if (hasExistingSecretWhenNullRequired(repo, sql)) {
      continue;
    }
    applySecretUpdate(repo, sql, params);
    applyMovedUpdate(repo, sql, params);
    updated.push(projectRepoRow(repo));
  }

  return { rows: updated, rowCount: updated.length };
}

function hasExistingSecretWhenNullRequired(
  repo: RepoRecord,
  sql: string,
): boolean {
  return (
    /WHERE[\s\S]*\bwebhook_secret\s+IS\s+NULL\b/i.test(sql) &&
    repo.webhook_secret !== null
  );
}

function applySecretUpdate(
  repo: RepoRecord,
  sql: string,
  params: unknown[],
): void {
  const coalesceSecret =
    /webhook_secret\s*=\s*COALESCE\s*\(\s*(?:lore\.repos\.)?webhook_secret\s*,\s*\$(\d+)\s*\)/i.exec(
      sql,
    );

  if (coalesceSecret && repo.webhook_secret === null) {
    repo.webhook_secret = String(params[Number(coalesceSecret[1]) - 1]);

    return;
  }

  if (coalesceSecret) {
    return;
  }

  const directSecret = /webhook_secret\s*=\s*\$(\d+)/i.exec(sql);

  if (directSecret) {
    const secretParam = params[Number(directSecret[1]) - 1];

    repo.webhook_secret = secretParam === null ? null : String(secretParam);
  }
}

function applyMovedUpdate(
  repo: RepoRecord,
  sql: string,
  params: unknown[],
): void {
  if (/webhook_moved\s*=\s*true\b/i.test(sql)) {
    repo.webhook_moved = true;

    return;
  }

  const movedParam = /webhook_moved\s*=\s*\$(\d+)/i.exec(sql);

  if (movedParam) {
    repo.webhook_moved = Boolean(params[Number(movedParam[1]) - 1]);
  }
}

function selectRepoRows(repos: RepoRecord[], sql: string, params: unknown[]) {
  if (sql.includes("id_count")) {
    const target = matchWhereRepos(repos, sql, params);

    return {
      rows: target.map((repo) => ({
        github_id: repo.github_id,
        id_count: repos.filter((other) => other.github_id === repo.github_id)
          .length,
      })),
      rowCount: target.length,
    };
  }

  if (sql.includes("AS onboarded")) {
    const target = matchWhereRepos(repos, sql, params);

    return {
      rows: target.map(() => ({ onboarded: 1 })),
      rowCount: target.length,
    };
  }

  if (/\bcount\s*\(/i.test(sql)) {
    return countRepoMoveRows(repos, sql);
  }

  if (sql.includes("<>")) {
    return selectConflictingRepoRows(repos, params);
  }

  const matched = matchWhereRepos(repos, sql, params);

  return { rows: matched.map(projectRepoRow), rowCount: matched.length };
}

function selectConflictingRepoRows(repos: RepoRecord[], params: unknown[]) {
  const githubId = String(params[0]);
  const fullName = String(params[1]).toLowerCase();
  const conflict = repos.filter(
    (repo) =>
      repo.github_id === githubId && repo.full_name.toLowerCase() !== fullName,
  );

  return { rows: conflict.map(projectRepoRow), rowCount: conflict.length };
}

function countRepoMoveRows(repos: RepoRecord[], sql: string) {
  const total = repos.length;
  const moved = repos.filter((repo) => repo.webhook_moved).length;
  const pending = total - moved;

  return {
    rows: [
      {
        total,
        moved,
        count: /\bwhere\b/i.test(sql) ? pending : total,
        pending,
        all_moved: total > 0 && pending === 0,
      },
    ],
    rowCount: 1,
  };
}

function matchWhereRepos(
  repos: RepoRecord[],
  sql: string,
  params: unknown[],
): RepoRecord[] {
  const paramStrings = params
    .filter((param) => param !== null && param !== undefined)
    .map((param) => String(param).toLowerCase());

  if (paramStrings.length === 0) {
    return /\bwhere\b/i.test(sql)
      ? repos.filter((repo) => !repo.webhook_moved)
      : repos;
  }

  return repos.filter((repo) =>
    [repo.full_name, repo.github_id, repo.id].some((field) =>
      paramStrings.includes(field.toLowerCase()),
    ),
  );
}

function projectRepoRow(repo: RepoRecord): Record<string, unknown> {
  return {
    ...repo,
    webhook_secret_encrypted: repo.webhook_secret,
    encrypted_secret: repo.webhook_secret,
    secret: repo.webhook_secret,
  };
}

function installGithubStub(repos: RepoRecord[], initialPlan: GithubStubPlan) {
  let plan = { ...initialPlan };
  const hooks = [...(initialPlan.initialHooks ?? [])];
  const writes: HookSnapshot[] = [];
  const pings: number[] = [];

  globalThis.fetch = async (input, init) => {
    const fetchRequest = await normalizeFetch(input, init);
    const url = new URL(fetchRequest.url);

    if (url.hostname === "floor.example.com") {
      return handleFloorRequest(url.pathname);
    }

    if (url.hostname !== "api.github.com") {
      return new Response("not found", { status: 404 });
    }

    return handleGithubRequest({
      url,
      fetchRequest,
      repos,
      hooks,
      writes,
      pings,
      plan,
    });
  };

  return {
    writes,
    pings,
    setPlan: (next: Partial<GithubStubPlan>) => {
      plan = { ...plan, ...next };
    },
  };
}

function handleFloorRequest(pathname: string): Response {
  if (pathname === "/blobs") {
    return jsonReply({ hash: `sha256-${"a".repeat(64)}` }, 201);
  }

  if (pathname === "/assembly-lines/onboard/start") {
    return jsonReply({ run: { id: "run-1" } }, 201);
  }

  return new Response("not found", { status: 404 });
}

interface GithubRequestCtx {
  url: URL;
  fetchRequest: { method: string; bodyText: string };
  repos: RepoRecord[];
  hooks: HookConfig[];
  writes: HookSnapshot[];
  pings: number[];
  plan: GithubStubPlan;
}

function handleGithubRequest(ctx: GithubRequestCtx): Response {
  const { url, fetchRequest, repos, hooks, writes, pings, plan } = ctx;
  const metaResponse = handleRepoMetaRequest(
    `${fetchRequest.method} ${decodeURIComponent(url.pathname)}`,
    plan.repoExistsOnGithub,
  );

  if (metaResponse) {
    return metaResponse;
  }

  const hookResponse = handleHookRouteRequest({
    url,
    fetchRequest,
    repos,
    hooks,
    writes,
    pings,
    plan,
  });

  return hookResponse ?? new Response("not found", { status: 404 });
}

function handleRepoMetaRequest(
  key: string,
  repoMeta: GithubStubPlan["repoExistsOnGithub"],
): Response | null {
  if (!repoMeta) {
    return null;
  }

  if (key === `GET /repos/${repoMeta.fullName}`) {
    return jsonReply({
      id: repoMeta.id,
      owner: { id: repoMeta.ownerId, login: repoMeta.fullName.split("/")[0] },
      name: repoMeta.fullName.split("/")[1],
      full_name: repoMeta.fullName,
      default_branch: "main",
    });
  }

  if (key === `GET /repos/${repoMeta.fullName}/git/ref/heads/main`) {
    return jsonReply({ object: { sha: "abc123" } });
  }

  if (key === `POST /repos/${repoMeta.fullName}/git/refs`) {
    return jsonReply({ ref: "refs/heads/lore/onboard/task-onboard-1" }, 201);
  }

  return null;
}

function handleHookRouteRequest(ctx: GithubRequestCtx): Response | null {
  return (
    handleHooksCollectionRequest(ctx) ??
    handleHookItemRequest(ctx) ??
    handleHookPingRoute(ctx)
  );
}

function handleHooksCollectionRequest(ctx: GithubRequestCtx): Response | null {
  const match = /^\/repos\/([^/]+\/[^/]+)\/hooks$/.exec(ctx.url.pathname);

  if (!match) {
    return null;
  }

  if (ctx.fetchRequest.method === "GET") {
    return handleHookList(ctx);
  }

  return ctx.fetchRequest.method === "POST"
    ? handleHookCreate(ctx, match[1])
    : null;
}

function handleHookList(ctx: GithubRequestCtx): Response {
  const listStatus = ctx.plan.listStatus ?? 200;

  if (listStatus >= 400) {
    return new Response("list hooks failed", { status: listStatus });
  }

  return jsonReply(ctx.hooks);
}

function handleHookItemRequest(ctx: GithubRequestCtx): Response | null {
  const match = /^\/repos\/([^/]+\/[^/]+)\/hooks\/(\d+)$/.exec(
    ctx.url.pathname,
  );

  if (!match || ctx.fetchRequest.method !== "PATCH") {
    return null;
  }

  return handleHookPatch(ctx, match[1], Number(match[2]));
}

function handleHookPingRoute(ctx: GithubRequestCtx): Response | null {
  const match = /^\/repos\/([^/]+\/[^/]+)\/hooks\/(\d+)\/pings$/.exec(
    ctx.url.pathname,
  );

  if (!match || ctx.fetchRequest.method !== "POST") {
    return null;
  }

  return handlePingRequest(
    Number(match[2]),
    ctx.plan.pingStatus ?? 204,
    ctx.pings,
  );
}

function handlePingRequest(
  hookId: number,
  pingStatus: number,
  pings: number[],
): Response {
  if (pingStatus >= 400) {
    return new Response("ping failed", { status: pingStatus });
  }
  pings.push(hookId);

  return new Response(null, { status: 204 });
}

function handleHookCreate(ctx: GithubRequestCtx, fullName: string): Response {
  const parsed = parseHookPayload(ctx.fetchRequest.bodyText);

  recordHookWrite(ctx, {
    method: "POST",
    path: `/repos/${fullName}/hooks`,
    fullName,
    sentSecret: parsed.secret,
  });

  const createStatus = ctx.plan.createStatus ?? 201;

  if (createStatus >= 400) {
    return new Response("create hook failed", { status: createStatus });
  }

  const created: HookConfig = {
    id: 88,
    active: true,
    events: parsed.events ?? [...REQUIRED_EVENTS],
    config: {
      url: parsed.url ?? WEBHOOK_URL,
      secret: parsed.secret,
    },
  };

  ctx.hooks.push(created);

  return jsonReply(created, createStatus);
}

function handleHookPatch(
  ctx: GithubRequestCtx,
  fullName: string,
  hookId: number,
): Response {
  const parsed = parseHookPayload(ctx.fetchRequest.bodyText);

  recordHookWrite(ctx, {
    method: "PATCH",
    path: `/repos/${fullName}/hooks/${hookId}`,
    fullName,
    sentSecret: parsed.secret,
  });

  const patchStatus = ctx.plan.patchStatus ?? 200;

  if (patchStatus >= 400) {
    return new Response("github error", { status: patchStatus });
  }

  return jsonReply(applyPatchToHook(ctx.hooks, hookId, parsed), 200);
}

interface ParsedHookBody {
  url: string | undefined;
  secret: string | undefined;
  events: string[] | undefined;
}

function applyPatchToHook(
  hooks: HookConfig[],
  hookId: number,
  parsed: ParsedHookBody,
): HookConfig | { id: number; active: boolean } {
  const existing = hooks.find((hook) => hook.id === hookId);

  if (!existing) {
    return { id: hookId, active: true };
  }
  existing.config = {
    url: parsed.url ?? existing.config.url,
    secret: parsed.secret,
  };
  existing.events = parsed.events ?? existing.events;

  return existing;
}

function recordHookWrite(
  ctx: Pick<GithubRequestCtx, "repos" | "writes">,
  entry: {
    method: string;
    path: string;
    fullName: string;
    sentSecret: string | undefined;
  },
): void {
  const stored = ctx.repos.find(
    (repo) => repo.full_name.toLowerCase() === entry.fullName.toLowerCase(),
  );

  ctx.writes.push({
    method: entry.method,
    path: entry.path,
    sentSecret: entry.sentSecret,
    storedSecretBeforeGithubWrite: stored ? stored.webhook_secret : null,
    movedBeforeGithubWrite: stored ? stored.webhook_moved : null,
  });
}

function parseHookPayload(bodyText: string): ParsedHookBody {
  if (!bodyText) {
    return { url: undefined, secret: undefined, events: undefined };
  }
  const raw = JSON.parse(bodyText) as {
    config?: { url?: string; secret?: string };
    events?: string[];
  };

  return {
    url: raw.config?.url,
    secret: raw.config?.secret,
    events: raw.events,
  };
}

async function normalizeFetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<{ method: string; url: string; bodyText: string }> {
  const methodOverride = init?.method;

  if (input instanceof Request) {
    return {
      method: (methodOverride ?? input.method).toUpperCase(),
      url: input.url,
      bodyText: await input.clone().text(),
    };
  }

  return {
    method: (methodOverride ?? "GET").toUpperCase(),
    url: String(input),
    bodyText: stringBody(init?.body),
  };
}

function stringBody(body: unknown): string {
  return typeof body === "string" ? body : "";
}

function jsonReply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Webhook rotation refusals (FR-371 to FR-373, FR-375)", () => {
  beforeEach(() => {
    configureEnv();
    useMirrorOwner(async () => null);
  });

  afterEach(() => {
    useMirrorOwner(null);
    setPool(null as never);
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
  });

  it("does not mark acme/app moved on a ping signed with LORE_WEBHOOK_SECRET instead of its own secret", async () => {
    const repo = {
      ...pendingRepo("r-acme", "acme/app", "101"),
      webhook_secret: sealSecret("acme-own-secret", ENCRYPTION_KEY),
    };
    const store = createStore([repo]);
    const server = buildServer(() => store.pool);

    const reply = await deliverPing(server, {
      repoId: 101,
      fullName: "acme/app",
      secret: SHARED_SECRET,
      deliveryId: "d-shared-ping",
    });

    expect({
      status: reply.statusCode,
      moved: store.repos[0].webhook_moved,
    }).toEqual({ status: 202, moved: false });
  });

  it("refuses a ping naming acme/app signed with acme/other's own secret and marks neither moved", async () => {
    const store = createStore([
      {
        ...pendingRepo("r-acme", "acme/app", "101"),
        webhook_secret: sealSecret("acme-own-secret", ENCRYPTION_KEY),
      },
      {
        ...pendingRepo("r-other", "acme/other", "202"),
        webhook_secret: sealSecret("other-own-secret", ENCRYPTION_KEY),
      },
    ]);
    const server = buildServer(() => store.pool);

    const reply = await deliverPing(server, {
      repoId: 101,
      fullName: "acme/app",
      secret: "other-own-secret",
      deliveryId: "d-cross-ping",
    });

    expect({
      status: reply.statusCode,
      moved: store.repos.map((entry) => entry.webhook_moved),
      events: store.eventInserts,
    }).toEqual({ status: 401, moved: [false, false], events: [] });
  });

  it("refuses an ensure with no credential or a made-up one, sealing no secret and writing nothing to GitHub", async () => {
    const store = createStore([pendingRepo("r-acme", "acme/app", "101")]);
    const github = installGithubStub(store.repos, {
      patchStatus: 200,
      pingStatus: 204,
      initialHooks: [loreHook(7, SHARED_SECRET)],
    });
    const server = buildServer(() => store.pool);

    const anonymous = await server.inject({
      method: "POST",
      url: "/api/repos/acme/app/webhook/ensure",
    });
    const madeUp = await ensureWebhook(server, "acme/app", "made-up-token");

    expect({
      anonymous: anonymous.statusCode,
      madeUp: madeUp.statusCode,
      secret: store.repos[0].webhook_secret,
      githubWrites: github.writes.length,
      pings: github.pings.length,
    }).toEqual({
      anonymous: 401,
      madeUp: 401,
      secret: null,
      githubWrites: 0,
      pings: 0,
    });
  });

  it("refuses an ensure whose stored secret cannot be opened, leaving it in place and writing nothing to GitHub", async () => {
    const unopenable = sealSecret(
      "sealed-under-another-key",
      randomBytes(32).toString("hex"),
    );
    const store = createStore([
      {
        ...pendingRepo("r-acme", "acme/app", "101"),
        webhook_secret: unopenable,
      },
    ]);
    const github = installGithubStub(store.repos, {
      patchStatus: 200,
      pingStatus: 204,
      initialHooks: [loreHook(7, SHARED_SECRET)],
    });
    const server = buildServer(() => store.pool);

    const reply = await ensureWebhook(server, "acme/app", STATION_TOKEN);

    expect({
      refused: reply.statusCode >= 400,
      secret: store.repos[0].webhook_secret,
      githubWrites: github.writes.length,
      pings: github.pings.length,
      moved: store.repos[0].webhook_moved,
    }).toEqual({
      refused: true,
      secret: unopenable,
      githubWrites: 0,
      pings: 0,
      moved: false,
    });
  });
});
