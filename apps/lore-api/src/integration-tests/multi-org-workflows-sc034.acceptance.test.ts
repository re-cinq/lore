import { generateKeyPairSync, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "@hapi/hapi";
import pg from "pg";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import {
  useMirrorOwner,
  useRunStarts,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { PgGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-pg.js";
import { reviewerGitHubFor } from "@re-cinq/lore-shared/project/github-installations/lore-reviewer.js";
import { PlatformGitHub } from "@re-cinq/lore-shared/project/lib/platform-github.js";
import { WRITE_LEVEL_ONBOARDING } from "@re-cinq/lore-shared/models/service-version.js";
import { PgSettings } from "@re-cinq/lore-shared/project/settings/settings-pg.js";
import {
  syncMirrorMain,
  type MirrorSyncDeps,
} from "@re-cinq/lore-shared/release/mirror-sync.js";
import type {
  MirrorPullRequest,
  MirrorPushPort,
} from "@re-cinq/lore-shared/project/workspace/mirror-push-port.js";
import { buildServer } from "../app/build-server.js";
import { setGitHubInstallationsPool } from "../outbound/github-client.js";
import { projectFor } from "../outbound/project-boot.js";
import { productionPackDeps } from "../work/pack/production-pack-deps.js";
import { restoreEnv } from "./restore-env.js";

const PRIMARY_INSTALLATION_ID = "81111111";
const SECONDARY_INSTALLATION_ID = "82222222";
const PRIMARY_REVIEWER_INSTALLATION_ID = "91111111";
const SECONDARY_REVIEWER_INSTALLATION_ID = "92222222";
const APP_ID = "12345";
const REVIEWER_APP_ID = "54321";

const SECONDARY_ORG = "secondary-org";
const SVC_REPO = `${SECONDARY_ORG}/svc`;
const ONBOARD_REPO = `${SECONDARY_ORG}/onboarded-svc`;
const MISSING_ONBOARD_REPO = `${SECONDARY_ORG}/missing-svc`;
const PRIVATE_MIRROR_SOURCE = `${SECONDARY_ORG}/private-svc`;
const PRIMARY_ORG = "primary-org";
const PUBLIC_MIRROR_TARGET = `${PRIMARY_ORG}/public-svc`;
const PACK_REPO = `${SECONDARY_ORG}/lore-pack`;

const SVC_GITHUB_ID = "200201";
const ONBOARD_GITHUB_ID = "200202";
const PRIVATE_GITHUB_ID = "200203";
const SECONDARY_OWNER_ID = "200200";

const RUN_ID = "sc034-run-1";
const VISIT_ID = "sc034-visit-1";
const FLOOR_URL = "http://floor.test";
const FLOOR_CREDENTIAL_TOKEN = "sc034-floor-cred-token";
const INGEST_TOKEN = "sc034-ingest-token";
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const SUSPENDED_AT = new Date("2026-11-29T09:00:00.000Z");

const APP_PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

const REVIEWER_PRIVATE_KEY = generateKeyPairSync("rsa", {
  modulusLength: 2048,
})
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

interface CapturedMirrorPull {
  sourceAuthArgs: string[];
  targetAuthArgs: string[];
}

interface RecordedRequest {
  method: string;
  path: string;
  auth: string;
}

interface GithubStubTrace {
  mintedInstallations: string[];
  reviewerMintedInstallations: string[];
  repoRequests: RecordedRequest[];
  floorStarts: string[];
  mirrorPulls: CapturedMirrorPull[];
}

describe("Secondary-organization workflow parity (SC-034)", () => {
  restoreEnv();

  let pool: pg.Pool;
  let savedFetch: typeof globalThis.fetch;
  let trace: GithubStubTrace;

  beforeAll(async () => {
    savedFetch = globalThis.fetch;
    pool = createTestPool();
    await pool.query("SELECT 1");
    setPool(pool);
    setGitHubInstallationsPool(() => pool);
    const settings = new PgSettings(pool);

    useMirrorOwner((repo) => settings.mirrorOwner(repo));
  }, 30_000);

  beforeEach(async () => {
    trace = createTrace();
    globalThis.fetch = createStubFetch(trace);
    await cleanupFixtureRows(pool);
    await seedReposAndRunStart(pool);
  });

  afterAll(async () => {
    globalThis.fetch = savedFetch;
    useRunStarts(null);
    useMirrorOwner(null);
    setGitHubInstallationsPool(null);
    setPool(null as never);
    await cleanupFixtureRows(pool);
    await pool.end();
  });

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#SC-034",
  })(
    "routes onboarding, git credentials, code review + lore-reviewer approval, release, cross-org public mirror sync, and client pack read for secondary-org through secondary-org's installation_id",
    async () => {
      configureMultiOrgEnv("omit-fallback");
      await seedInstallations(pool, "active");
      const server = buildServer(() => pool, 0);

      try {
        const onboardOutcome = await runOnboardingWorkflow(server);
        const credentialOutcome = await runGitCredentialWorkflow(server);
        const reviewOutcome = await runCodeReviewWorkflow(trace);
        const releaseOutcome = await runReleaseWorkflow(server, trace);
        const mirrorOutcome = await runMirrorWorkflow(pool, server, trace);
        const packOutcome = await runPackWorkflow(pool, trace);

        expect({
          onboardStatus: onboardOutcome.statusCode,
          onboardWebhookOk: onboardOutcome.webhookOk,
          onboardCreateAuth: lastAuth(
            trace,
            "POST",
            `/repos/${ONBOARD_REPO}/hooks`,
          ),
          credentialStatus: credentialOutcome.statusCode,
          credentialPassword: credentialOutcome.password,
          reviewerConfigured: reviewOutcome.reviewerConfigured,
          reviewerAuth: reviewOutcome.reviewerAuth,
          loreCheckAuth: reviewOutcome.loreCheckAuth,
          releaseStatus: releaseOutcome.statusCode,
          releaseHeadAuth: releaseOutcome.headAuth,
          releaseFloorStarts: releaseOutcome.floorStarts,
          mirrorDecision: mirrorOutcome.decision,
          mirrorSourceAuthArgs: mirrorOutcome.sourceAuthArgs,
          mirrorTargetAuthArgs: mirrorOutcome.targetAuthArgs,
          mirrorPrAuth: mirrorOutcome.mirrorPrAuth,
          mirrorMoveStatus: mirrorOutcome.moveStatus,
          mirrorVarAuth: mirrorOutcome.mirrorVarAuth,
          packFilePaths: packOutcome.filePaths,
          packFileAuth: packOutcome.fileAuth,
          primaryReviewerMints: trace.reviewerMintedInstallations.filter(
            (id) => id === PRIMARY_REVIEWER_INSTALLATION_ID,
          ),
        }).toEqual({
          onboardStatus: 200,
          onboardWebhookOk: true,
          onboardCreateAuth: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          credentialStatus: 200,
          credentialPassword: `ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          reviewerConfigured: true,
          reviewerAuth: `token ghs_rev_${SECONDARY_REVIEWER_INSTALLATION_ID}`,
          loreCheckAuth: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          releaseStatus: 202,
          releaseHeadAuth: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          releaseFloorStarts: ["/assembly-lines/release/start"],
          mirrorDecision: "open-pr",
          mirrorSourceAuthArgs: expectedGitAuthArgs(
            `ghs_inst_${PRIMARY_INSTALLATION_ID}`,
          ),
          mirrorTargetAuthArgs: expectedGitAuthArgs(
            `ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          ),
          mirrorPrAuth: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          mirrorMoveStatus: 200,
          mirrorVarAuth: `token ghs_inst_${PRIMARY_INSTALLATION_ID}`,
          packFilePaths: ["triage/pipeline.yaml"],
          packFileAuth: `token ghs_inst_${SECONDARY_INSTALLATION_ID}`,
          primaryReviewerMints: [],
        });
      } finally {
        await server.stop();
      }
    },
  );

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#SC-034",
  })(
    "fails closed naming secondary-org without asking GitHub or falling back to primary-org's installation when secondary-org's installation is missing",
    async () => {
      configureMultiOrgEnv("with-primary-fallback");
      await seedInstallations(pool, "missing");
      const server = buildServer(() => pool, 0);

      try {
        const refusal = await exerciseRefusedWorkflows(pool, server, trace);

        expect({
          onboardStatus: refusal.onboardStatus,
          onboardNamesOrg: refusal.onboardBody.includes(SECONDARY_ORG),
          credentialStatus: refusal.credentialStatus,
          credentialCode: refusal.credentialBody.includes(
            "organization_not_connected",
          ),
          reviewNamesOrg: refusal.reviewError.includes(SECONDARY_ORG),
          reviewCode: refusal.reviewError.includes(
            "organization_not_connected",
          ),
          releaseStatus: refusal.releaseStatus,
          releaseNamesOrg: refusal.releaseBody.includes(SECONDARY_ORG),
          mirrorNamesOrg: refusal.mirrorError.includes(SECONDARY_ORG),
          mirrorCode: refusal.mirrorError.includes(
            "organization_not_connected",
          ),
          packNamesOrg: refusal.packError.includes(SECONDARY_ORG),
          packCode: refusal.packError.includes("organization_not_connected"),
          mintedInstallations: trace.mintedInstallations,
          secondaryRepoRequests: trace.repoRequests.filter((req) =>
            req.path.startsWith(`/repos/${SECONDARY_ORG}/`),
          ),
          floorStarts: trace.floorStarts,
        }).toEqual({
          onboardStatus: 403,
          onboardNamesOrg: true,
          credentialStatus: 409,
          credentialCode: true,
          reviewNamesOrg: true,
          reviewCode: true,
          releaseStatus: 403,
          releaseNamesOrg: true,
          mirrorNamesOrg: true,
          mirrorCode: true,
          packNamesOrg: true,
          packCode: true,
          mintedInstallations: [],
          secondaryRepoRequests: [],
          floorStarts: [],
        });
      } finally {
        await server.stop();
      }
    },
  );

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#SC-034",
  })(
    "fails closed naming secondary-org without asking GitHub or falling back to primary-org's installation when secondary-org's installation is suspended",
    async () => {
      configureMultiOrgEnv("with-primary-fallback");
      await seedInstallations(pool, "suspended");
      const server = buildServer(() => pool, 0);

      try {
        const refusal = await exerciseRefusedWorkflows(pool, server, trace);

        expect({
          onboardStatus: refusal.onboardStatus,
          onboardNamesOrg: refusal.onboardBody.includes(SECONDARY_ORG),
          credentialStatus: refusal.credentialStatus,
          credentialCode: refusal.credentialBody.includes(
            "installation_suspended",
          ),
          reviewNamesOrg: refusal.reviewError.includes(SECONDARY_ORG),
          reviewCode: refusal.reviewError.includes("installation_suspended"),
          releaseStatus: refusal.releaseStatus,
          releaseNamesOrg: refusal.releaseBody.includes(SECONDARY_ORG),
          mirrorNamesOrg: refusal.mirrorError.includes(SECONDARY_ORG),
          mirrorCode: refusal.mirrorError.includes("installation_suspended"),
          packNamesOrg: refusal.packError.includes(SECONDARY_ORG),
          packCode: refusal.packError.includes("installation_suspended"),
          mintedInstallations: trace.mintedInstallations,
          secondaryRepoRequests: trace.repoRequests.filter((req) =>
            req.path.startsWith(`/repos/${SECONDARY_ORG}/`),
          ),
          floorStarts: trace.floorStarts,
        }).toEqual({
          onboardStatus: 403,
          onboardNamesOrg: true,
          credentialStatus: 409,
          credentialCode: true,
          reviewNamesOrg: true,
          reviewCode: true,
          releaseStatus: 403,
          releaseNamesOrg: true,
          mirrorNamesOrg: true,
          mirrorCode: true,
          packNamesOrg: true,
          packCode: true,
          mintedInstallations: [],
          secondaryRepoRequests: [],
          floorStarts: [],
        });
      } finally {
        await server.stop();
      }
    },
  );
});

async function runOnboardingWorkflow(server: Server) {
  const response = await server.inject({
    method: "POST",
    url: "/api/onboard",
    headers: { authorization: `Bearer ${INGEST_TOKEN}` },
    payload: { repo: ONBOARD_REPO },
  });
  const webhook = await server.inject({
    method: "POST",
    url: `/api/repos/${ONBOARD_REPO}/onboarding/webhook`,
    headers: { authorization: `Bearer ${INGEST_TOKEN}` },
  });

  return {
    statusCode: response.statusCode,
    webhookOk: (webhook.result as { ok?: boolean }).ok === true,
  };
}

async function runGitCredentialWorkflow(server: Server) {
  const response = await server.inject({
    method: "POST",
    url: "/api/floor/git-credential",
    headers: { authorization: `Bearer ${FLOOR_CREDENTIAL_TOKEN}` },
    payload: {
      repoUrl: `https://github.com/${SVC_REPO}`,
      access: "write",
      runId: RUN_ID,
      visitId: VISIT_ID,
    },
  });
  const body = response.result as { password?: string };

  return {
    statusCode: response.statusCode,
    password: body.password ?? null,
  };
}

async function runCodeReviewWorkflow(trace: GithubStubTrace) {
  const project = await projectFor(SVC_REPO);

  await project.repo.upsertCheckRun({
    name: "lore/code-review",
    headSha: "head-sha-5",
    status: "completed",
    conclusion: "success",
    title: "Code review passed",
    summary: "All checks clear",
  });

  const reviewer = await reviewerGitHubFor(SVC_REPO);

  if (reviewer) {
    await reviewer.review(SVC_REPO, 5, "Approved by lore-reviewer", "APPROVE");
  }

  return {
    reviewerConfigured: reviewer !== null,
    reviewerAuth: lastAuth(trace, "POST", `/repos/${SVC_REPO}/pulls/5/reviews`),
    loreCheckAuth: lastAuth(trace, "POST", `/repos/${SVC_REPO}/check-runs`),
  };
}

async function runReleaseWorkflow(server: Server, trace: GithubStubTrace) {
  const beforeCount = trace.floorStarts.length;
  const response = await server.inject({
    method: "POST",
    url: `/api/repos/${SVC_REPO}/release`,
    headers: { authorization: `Bearer ${INGEST_TOKEN}` },
  });

  return {
    statusCode: response.statusCode,
    headAuth: lastAuth(trace, "GET", `/repos/${SVC_REPO}/git/ref/heads/main`),
    floorStarts: trace.floorStarts.slice(beforeCount),
  };
}

async function runMirrorWorkflow(
  pool: pg.Pool,
  server: Server,
  trace: GithubStubTrace,
) {
  const mirrorSyncResult = await syncMirrorMain(
    mirrorSyncDepsFor(pool, trace),
    PRIVATE_MIRROR_SOURCE,
  );
  const moveResponse = await server.inject({
    method: "POST",
    url: `/api/repos/${PRIVATE_MIRROR_SOURCE}/mirror/move`,
    headers: { authorization: `Bearer ${INGEST_TOKEN}` },
    payload: { confirm: PUBLIC_MIRROR_TARGET },
  });
  const capturedPull = trace.mirrorPulls.at(-1);

  return {
    decision: mirrorSyncResult.decision,
    sourceAuthArgs: capturedPull?.sourceAuthArgs ?? [],
    targetAuthArgs: capturedPull?.targetAuthArgs ?? [],
    mirrorPrAuth: lastAuth(
      trace,
      "POST",
      `/repos/${PRIVATE_MIRROR_SOURCE}/pulls`,
    ),
    moveStatus: moveResponse.statusCode,
    mirrorVarAuth: lastAuth(
      trace,
      "PATCH",
      `/repos/${PUBLIC_MIRROR_TARGET}/actions/variables/LORE_MIRROR`,
    ),
  };
}

async function runPackWorkflow(pool: pg.Pool, trace: GithubStubTrace) {
  const pack = await productionPackDeps(pool, process.env).fetch();

  return {
    filePaths: pack.files.map((file) => file.path),
    fileAuth: lastAuth(
      trace,
      "GET",
      `/repos/${PACK_REPO}/contents/triage/pipeline.yaml`,
    ),
  };
}

async function exerciseRefusedWorkflows(
  pool: pg.Pool,
  server: Server,
  trace: GithubStubTrace,
) {
  const onboardResponse = await server.inject({
    method: "POST",
    url: "/api/onboard",
    headers: { authorization: `Bearer ${INGEST_TOKEN}` },
    payload: { repo: MISSING_ONBOARD_REPO },
  });
  const credentialResponse = await server.inject({
    method: "POST",
    url: "/api/floor/git-credential",
    headers: { authorization: `Bearer ${FLOOR_CREDENTIAL_TOKEN}` },
    payload: {
      repoUrl: `https://github.com/${SVC_REPO}`,
      access: "write",
      runId: RUN_ID,
      visitId: VISIT_ID,
    },
  });
  const reviewError = await captureRejection(async () => {
    const project = await projectFor(SVC_REPO);

    await project.repo.upsertCheckRun({
      name: "lore/code-review",
      headSha: "head-sha-5",
      status: "completed",
      conclusion: "success",
      title: "Code review passed",
      summary: "All checks clear",
    });
  });
  const releaseResponse = await server.inject({
    method: "POST",
    url: `/api/repos/${SVC_REPO}/release`,
    headers: { authorization: `Bearer ${INGEST_TOKEN}` },
  });
  const mirrorError = await captureRejection(() =>
    syncMirrorMain(mirrorSyncDepsFor(pool, trace), PRIVATE_MIRROR_SOURCE),
  );
  const packError = await captureRejection(() =>
    productionPackDeps(pool, process.env).fetch(),
  );

  return {
    onboardStatus: onboardResponse.statusCode,
    onboardBody: responseText(onboardResponse.result, onboardResponse.payload),
    credentialStatus: credentialResponse.statusCode,
    credentialBody: responseText(
      credentialResponse.result,
      credentialResponse.payload,
    ),
    reviewError,
    releaseStatus: releaseResponse.statusCode,
    releaseBody: responseText(releaseResponse.result, releaseResponse.payload),
    mirrorError,
    packError,
  };
}

function mirrorSyncDepsFor(
  pool: pg.Pool,
  trace: GithubStubTrace,
): MirrorSyncDeps {
  const github = new PlatformGitHub(
    process.env,
    new PgGithubInstallations(pool),
  );
  const mirrorPush: MirrorPushPort = {
    push: async () => ({
      kind: "pushed",
      sha: "pub-sha-1",
      tag: "v1.0.0",
    }),
    pullBranch: async (request: MirrorPullRequest) => {
      trace.mirrorPulls.push({
        sourceAuthArgs: request.sourceAuthArgs,
        targetAuthArgs: request.targetAuthArgs,
      });

      return {
        kind: "pushed",
        publicHead: "pub-sha-1",
        ahead: 1,
        commits: [{ sha: "pub-sha-1", subject: "Public commit" }],
        mergedHeadOutsideTarget: false,
      };
    },
  };

  return {
    settings: new PgSettings(pool, github),
    pulls: github,
    defaultBranch: (repo) => github.getDefaultBranch(repo),
    mintToken: (repo, permissions) =>
      github.getInstallationToken(repo, permissions),
    mirrorPush: () => mirrorPush,
  };
}

function captureRejection(action: () => Promise<unknown>): Promise<string> {
  return action().then(
    () => "",
    (error: unknown) =>
      error instanceof Error ? error.message : String(error),
  );
}

function responseText(parsed: unknown, payload: string): string {
  return parsed ? JSON.stringify(parsed) : payload;
}

function lastAuth(
  trace: GithubStubTrace,
  method: string,
  path: string,
): string | null {
  const found = [...trace.repoRequests]
    .reverse()
    .find((entry) => entry.method === method && entry.path === path);

  return found?.auth ?? null;
}

function expectedGitAuthArgs(token: string): string[] {
  const encoded = Buffer.from(`x-access-token:${token}`).toString("base64");

  return [
    "-c",
    `http.https://github.com/.extraheader=Authorization: Basic ${encoded}`,
  ];
}

function configureMultiOrgEnv(
  fallbackMode: "omit-fallback" | "with-primary-fallback",
): void {
  process.env.GITHUB_ORG = PRIMARY_ORG;
  process.env.GITHUB_ORGS = `${PRIMARY_ORG},${SECONDARY_ORG}`;
  process.env.GITHUB_APP_ID = APP_ID;
  process.env.GITHUB_APP_PRIVATE_KEY = APP_PRIVATE_KEY;
  delete process.env.GITHUB_TOKEN;
  delete process.env.GITHUB_APP_INSTALLATION_ID;

  if (fallbackMode === "with-primary-fallback") {
    process.env.GITHUB_APP_INSTALLATION_ID = PRIMARY_INSTALLATION_ID;
  }

  process.env.LORE_REVIEWER_APP_ID = REVIEWER_APP_ID;
  process.env.LORE_REVIEWER_APP_PRIVATE_KEY = REVIEWER_PRIVATE_KEY;
  delete process.env.LORE_REVIEWER_APP_INSTALLATION_ID;
  process.env.LORE_PACK_REPO = PACK_REPO;
  process.env.LORE_PACK_REF = "main";
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "sc034-floor-service-token";
  process.env.FLOOR_GIT_CREDENTIAL_TOKEN = FLOOR_CREDENTIAL_TOKEN;
  process.env.LORE_INGEST_TOKEN = INGEST_TOKEN;
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  process.env.LORE_WEBHOOK_URL = "https://lore.example.com/api/events";
  process.env.LORE_WEBHOOK_SECRET = "sc034-webhook-secret";
}

function createTestPool(): pg.Pool {
  return new pg.Pool({
    host: process.env.LORE_DB_HOST || "localhost",
    port: Number(process.env.LORE_DB_PORT || "5432"),
    database: process.env.LORE_DB_NAME || "lore",
    user: process.env.LORE_DB_USER || "lore",
    password: process.env.LORE_DB_PASSWORD || "lore",
  });
}

async function seedInstallations(
  pool: pg.Pool,
  secondaryState: "active" | "missing" | "suspended",
): Promise<void> {
  const installations = new PgGithubInstallations(pool);

  await installations.upsert({
    installationId: PRIMARY_INSTALLATION_ID,
    accountLogin: PRIMARY_ORG,
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });

  if (secondaryState === "missing") {
    return;
  }

  await installations.upsert({
    installationId: SECONDARY_INSTALLATION_ID,
    accountLogin: SECONDARY_ORG,
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: secondaryState === "suspended" ? SUSPENDED_AT : null,
  });
}

async function seedReposAndRunStart(pool: pg.Pool): Promise<void> {
  await pool.query(
    `INSERT INTO lore.repos (
       owner, name, full_name, github_id, owner_id, default_branch,
       onboarding_pr_merged, settings
     )
     VALUES
       ($1, 'svc', $2, $3, $4, 'main', true, '{}'::jsonb),
       ($1, 'private-svc', $5, $6, $4, 'main', true, $7::jsonb)
     ON CONFLICT (full_name) DO UPDATE SET
       github_id = EXCLUDED.github_id,
       owner_id = EXCLUDED.owner_id,
       default_branch = EXCLUDED.default_branch,
       onboarding_pr_merged = EXCLUDED.onboarding_pr_merged,
       settings = EXCLUDED.settings`,
    [
      SECONDARY_ORG,
      SVC_REPO,
      SVC_GITHUB_ID,
      SECONDARY_OWNER_ID,
      PRIVATE_MIRROR_SOURCE,
      PRIVATE_GITHUB_ID,
      JSON.stringify({ public_mirror: PUBLIC_MIRROR_TARGET }),
    ],
  );

  await pool.query(
    `INSERT INTO lore.run_starts (run_id, start_kind, actor_github_id, github_repo_id)
     VALUES ($1, 'schedule', NULL, $2)
     ON CONFLICT (run_id) DO NOTHING`,
    [RUN_ID, SVC_GITHUB_ID],
  );
  await pool.query(
    `INSERT INTO lore.service_versions (service, build, packages, started_at)
     VALUES ('stations', 'sc034', $1::jsonb, now())
     ON CONFLICT (service) DO UPDATE SET
       packages = lore.service_versions.packages || EXCLUDED.packages`,
    [JSON.stringify({ [WRITE_LEVEL_ONBOARDING]: "yes" })],
  );
}

async function cleanupFixtureRows(pool: pg.Pool): Promise<void> {
  await pool.query(
    `DELETE FROM pipeline.audit_log
      WHERE repo LIKE $1 OR repo LIKE $2`,
    [`${PRIMARY_ORG}/%`, `${SECONDARY_ORG}/%`],
  );
  await pool.query(
    `DELETE FROM pipeline.task_events
      WHERE task_id IN (
        SELECT id FROM pipeline.tasks
         WHERE target_repo LIKE $1 OR target_repo LIKE $2
      )`,
    [`${PRIMARY_ORG}/%`, `${SECONDARY_ORG}/%`],
  );
  await pool.query(
    `DELETE FROM pipeline.tasks
      WHERE target_repo LIKE $1 OR target_repo LIKE $2`,
    [`${PRIMARY_ORG}/%`, `${SECONDARY_ORG}/%`],
  );
  await pool.query(
    `DELETE FROM lore.run_starts
      WHERE run_id = $1 OR github_repo_id = ANY($2::bigint[])`,
    [RUN_ID, [SVC_GITHUB_ID, ONBOARD_GITHUB_ID, PRIVATE_GITHUB_ID]],
  );
  await pool.query(`DELETE FROM lore.repos WHERE owner = ANY($1::text[])`, [
    [PRIMARY_ORG, SECONDARY_ORG],
  ]);
  await pool.query(
    `DELETE FROM lore.github_installations
      WHERE account_login = ANY($1::text[])
         OR installation_id = ANY($2::bigint[])`,
    [
      [PRIMARY_ORG, SECONDARY_ORG],
      [PRIMARY_INSTALLATION_ID, SECONDARY_INSTALLATION_ID],
    ],
  );
}

function createTrace(): GithubStubTrace {
  return {
    mintedInstallations: [],
    reviewerMintedInstallations: [],
    repoRequests: [],
    floorStarts: [],
    mirrorPulls: [],
  };
}

function createStubFetch(trace: GithubStubTrace): typeof globalThis.fetch {
  return async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input.toString();
    const { pathname, origin } = new URL(rawUrl);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const auth = authorizationHeaderOf(input, init);

    if (origin === FLOOR_URL) {
      return routeFloorRequest(method, decodeURIComponent(pathname), trace);
    }

    return routeGithubRequest(
      method,
      decodeURIComponent(pathname),
      auth,
      trace,
    );
  };
}

const FLOOR_EXACT_ROUTES: Record<string, () => Response> = {
  [`GET /assembly-runs/${RUN_ID}`]: () =>
    jsonResponse(200, {
      run: {
        id: RUN_ID,
        lineId: "code-review",
        lineHash: "h1",
        repo: `github.com/${SVC_REPO}`,
        subjectKey: null,
        startItems: {},
        outcome: null,
        reason: null,
        createdAt: "2026-11-29T10:00:00.000Z",
        finishedAt: null,
      },
      bag: {},
    }),
  [`GET /station-runs/${VISIT_ID}`]: () =>
    jsonResponse(200, {
      id: VISIT_ID,
      runId: RUN_ID,
      nodeId: "review",
      iteration: 1,
      stationHash: null,
      agentDefinitionHash: null,
      brief: { needs: {}, writes: [], prompt: "" },
      report: null,
      worker: null,
      requestedBy: null,
      branch: null,
      deadline: null,
      openedAt: "2026-11-29T10:00:00.000Z",
      finishedAt: null,
      resumedFrom: null,
      agentSettings: null,
      cost: null,
    }),
  "GET /assembly-runs": () =>
    jsonResponse(200, { items: [], nextCursor: null }),
  "POST /blobs": () => jsonResponse(201, { hash: `sha256-${"a".repeat(64)}` }),
};

function routeFloorRequest(
  method: string,
  pathname: string,
  trace: GithubStubTrace,
): Response {
  const exact = FLOOR_EXACT_ROUTES[`${method} ${pathname}`];

  if (exact) {
    return exact();
  }

  if (method === "POST" && pathname.endsWith("/start")) {
    trace.floorStarts.push(pathname);

    return jsonResponse(201, {
      run: { id: `floor-run-${trace.floorStarts.length}` },
      joined: false,
    });
  }

  return jsonResponse(404, { title: "Not Found", status: 404 });
}

function routeGithubRequest(
  method: string,
  pathname: string,
  auth: string,
  trace: GithubStubTrace,
): Response {
  const tokenResponse = routeGithubAppRequest(method, pathname, auth, trace);

  if (tokenResponse) {
    return tokenResponse;
  }

  if (pathname.startsWith("/repos/")) {
    trace.repoRequests.push({ method, path: pathname, auth });

    return routeGithubRepoRequest(method, pathname);
  }

  return jsonResponse(404, { message: `Unhandled ${method} ${pathname}` });
}

function routeGithubAppRequest(
  method: string,
  pathname: string,
  auth: string,
  trace: GithubStubTrace,
): Response | null {
  if (`${method} ${pathname}` === "GET /app/installations") {
    return appInstallationsResponse(auth);
  }

  const orgInstallMatch = /^\/orgs\/([^/]+)\/installation$/.exec(pathname);

  if (method === "GET" && orgInstallMatch) {
    return orgInstallationResponse(orgInstallMatch[1], jwtIssuerOf(auth));
  }

  const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
    pathname,
  );

  if (method === "POST" && tokenMatch) {
    return mintInstallationTokenResponse(tokenMatch[1], trace);
  }

  return null;
}

function appInstallationsResponse(auth: string): Response {
  const [primaryId, secondaryId] =
    jwtIssuerOf(auth) === REVIEWER_APP_ID
      ? [PRIMARY_REVIEWER_INSTALLATION_ID, SECONDARY_REVIEWER_INSTALLATION_ID]
      : [PRIMARY_INSTALLATION_ID, SECONDARY_INSTALLATION_ID];

  return jsonResponse(200, [
    { id: Number(primaryId), account: { login: PRIMARY_ORG } },
    { id: Number(secondaryId), account: { login: SECONDARY_ORG } },
  ]);
}

function orgInstallationResponse(org: string, issuer: string | null): Response {
  if (issuer === REVIEWER_APP_ID) {
    const id =
      org === SECONDARY_ORG
        ? SECONDARY_REVIEWER_INSTALLATION_ID
        : PRIMARY_REVIEWER_INSTALLATION_ID;

    return jsonResponse(200, { id: Number(id), account: { login: org } });
  }

  const id =
    org === SECONDARY_ORG ? SECONDARY_INSTALLATION_ID : PRIMARY_INSTALLATION_ID;

  return jsonResponse(200, { id: Number(id), account: { login: org } });
}

function mintInstallationTokenResponse(
  installationId: string,
  trace: GithubStubTrace,
): Response {
  const isReviewer =
    installationId === PRIMARY_REVIEWER_INSTALLATION_ID ||
    installationId === SECONDARY_REVIEWER_INSTALLATION_ID;

  if (isReviewer) {
    trace.reviewerMintedInstallations.push(installationId);

    return jsonResponse(201, {
      token: `ghs_rev_${installationId}`,
      expires_at: "2099-01-01T00:00:00Z",
    });
  }

  trace.mintedInstallations.push(installationId);

  return jsonResponse(201, {
    token: `ghs_inst_${installationId}`,
    expires_at: "2099-01-01T00:00:00Z",
  });
}

function routeGithubRepoRequest(method: string, pathname: string): Response {
  const repoMetadata = routeRepoMetadata(method, pathname);

  if (repoMetadata) {
    return repoMetadata;
  }

  const branchOrHook = routeBranchAndHooks(method, pathname);

  if (branchOrHook) {
    return branchOrHook;
  }

  return routeReviewMirrorAndPack(method, pathname);
}

const REPO_METADATA_BY_ROUTE: Record<
  string,
  { id: string; name: string; fullName: string }
> = {
  [`GET /repos/${SVC_REPO}`]: {
    id: SVC_GITHUB_ID,
    name: "svc",
    fullName: SVC_REPO,
  },
  [`GET /repos/${ONBOARD_REPO}`]: {
    id: ONBOARD_GITHUB_ID,
    name: "onboarded-svc",
    fullName: ONBOARD_REPO,
  },
  [`GET /repos/${PRIVATE_MIRROR_SOURCE}`]: {
    id: PRIVATE_GITHUB_ID,
    name: "private-svc",
    fullName: PRIVATE_MIRROR_SOURCE,
  },
};

function routeRepoMetadata(method: string, pathname: string): Response | null {
  const entry = REPO_METADATA_BY_ROUTE[`${method} ${pathname}`];

  if (!entry) {
    return null;
  }

  return jsonResponse(200, {
    id: Number(entry.id),
    name: entry.name,
    full_name: entry.fullName,
    default_branch: "main",
    owner: { id: Number(SECONDARY_OWNER_ID), login: SECONDARY_ORG },
  });
}

const BRANCH_AND_HOOK_EXACT_ROUTES: Record<string, () => Response> = {
  [`GET /repos/${ONBOARD_REPO}/hooks`]: () => jsonResponse(200, []),
  [`POST /repos/${ONBOARD_REPO}/hooks`]: () => jsonResponse(201, { id: 501 }),
};

function routeBranchAndHooks(
  method: string,
  pathname: string,
): Response | null {
  const exact = BRANCH_AND_HOOK_EXACT_ROUTES[`${method} ${pathname}`];

  if (exact) {
    return exact();
  }

  if (method === "GET" && pathname.endsWith("/git/ref/heads/main")) {
    return jsonResponse(200, { object: { sha: "c0ffee1" } });
  }

  return routeBranchAndHookPost(method, pathname);
}

function routeBranchAndHookPost(
  method: string,
  pathname: string,
): Response | null {
  if (method !== "POST") {
    return null;
  }

  if (pathname.endsWith("/git/refs")) {
    return jsonResponse(201, { ref: "refs/heads/lore/onboard/created" });
  }

  if (pathname.endsWith("/hooks/501/pings")) {
    return new Response(null, { status: 204 });
  }

  return null;
}

const REVIEW_MIRROR_AND_PACK_ROUTES: Record<string, () => Response> = {
  [`GET /repos/${SVC_REPO}/commits/head-sha-5/check-runs`]: () =>
    jsonResponse(200, { total_count: 0, check_runs: [] }),
  [`POST /repos/${SVC_REPO}/check-runs`]: () => jsonResponse(201, { id: 901 }),
  [`POST /repos/${SVC_REPO}/pulls/5/reviews`]: () =>
    jsonResponse(200, { id: 701, state: "APPROVED" }),
  [`GET /repos/${PRIVATE_MIRROR_SOURCE}/pulls`]: () => jsonResponse(200, []),
  [`POST /repos/${PRIVATE_MIRROR_SOURCE}/pulls`]: () =>
    jsonResponse(201, {
      number: 12,
      html_url: `https://github.com/${PRIVATE_MIRROR_SOURCE}/pull/12`,
      state: "open",
      title: "Merge public main",
      head: { ref: "sync/public-main", sha: "pub-sha-1" },
      base: { ref: "main" },
    }),
  [`POST /repos/${PRIVATE_MIRROR_SOURCE}/issues/12/labels`]: () =>
    jsonResponse(200, [{ name: "agent-generated" }]),
  [`PATCH /repos/${PUBLIC_MIRROR_TARGET}/actions/variables/LORE_MIRROR`]: () =>
    new Response(null, { status: 204 }),
  [`GET /repos/${PACK_REPO}/git/trees/c0ffee1`]: () =>
    jsonResponse(200, {
      truncated: false,
      tree: [{ type: "blob", path: "triage/pipeline.yaml" }],
    }),
  [`GET /repos/${PACK_REPO}/contents/triage/pipeline.yaml`]: () =>
    jsonResponse(200, {
      type: "file",
      encoding: "base64",
      content: Buffer.from("line: {}").toString("base64"),
    }),
};

function routeReviewMirrorAndPack(method: string, pathname: string): Response {
  const responder = REVIEW_MIRROR_AND_PACK_ROUTES[`${method} ${pathname}`];

  return responder
    ? responder()
    : jsonResponse(404, { message: `Unhandled ${method} ${pathname}` });
}

function jwtIssuerOf(auth: string): string | null {
  const match = /^Bearer\s+([^.]+)\.([^.]+)\.([^.]+)$/i.exec(auth);

  if (!match) {
    return null;
  }

  const parsed = JSON.parse(
    Buffer.from(match[2], "base64url").toString("utf8"),
  ) as { iss?: string | number };

  return parsed.iss === undefined ? null : String(parsed.iss);
}

function authorizationHeaderOf(
  input: string | URL | Request,
  init?: RequestInit,
): string {
  const headers =
    init?.headers ?? (input instanceof Request ? input.headers : undefined);

  return headers ? (new Headers(headers).get("authorization") ?? "") : "";
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
