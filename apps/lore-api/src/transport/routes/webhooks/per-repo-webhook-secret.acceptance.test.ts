import { createHmac } from "node:crypto";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useRateLimitSafeClock } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";
import { sealSecret } from "../../../outbound/secret-cipher.js";

const SHARED_SECRET = "shared-legacy-webhook-secret";
const ACME_SECRET = "acme-per-repo-webhook-secret";
const OTHER_SECRET = "other-per-repo-webhook-secret";
const ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const ORIGINAL_ENV = { ...process.env };

interface RepoFixture {
  id: string;
  owner: string;
  name: string;
  full_name: string;
  github_id: string;
  webhook_secret: string | null;
  webhook_moved: boolean;
}

describe("POST /api/webhook/github per-repository webhook secrets (FR-110..FR-113, FR-115, FR-374)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    delete process.env.LORE_DGRAPH_HTTP;
    process.env.LORE_WEBHOOK_SECRET = SHARED_SECRET;
    process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("verifies deliveries against the encrypted per-repository secret keyed by GitHub numeric id even after a rename and refuses another repository's secret or raw ciphertext", async () => {
    const sealedAcme = sealSecret(ACME_SECRET, ENCRYPTION_KEY);
    const sealedOther = sealSecret(OTHER_SECRET, ENCRYPTION_KEY);
    const store = createWebhookStore([
      pendingRepoFixture("r-acme", "acme/app", "101", sealedAcme),
      pendingRepoFixture("r-other", "other/lib", "202", sealedOther),
    ]);

    const renamedBody = pullRequestBody(101, "acme/renamed");
    const valid = await deliverWebhook(store.pool, renamedBody, {
      "x-hub-signature-256": signedWith(renamedBody, ACME_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-per-repo-1",
    });

    const originalBody = pullRequestBody(101, "acme/app");
    const otherRepoSigned = await deliverWebhook(store.pool, originalBody, {
      "x-hub-signature-256": signedWith(originalBody, OTHER_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-per-repo-2",
    });
    const ciphertextSigned = await deliverWebhook(store.pool, originalBody, {
      "x-hub-signature-256": signedWith(originalBody, sealedAcme),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-per-repo-3",
    });

    expect({
      validStatus: valid.statusCode,
      validBody: valid.result,
      otherRepoStatus: otherRepoSigned.statusCode,
      ciphertextStatus: ciphertextSigned.statusCode,
      insertCount: store.eventInserts.length,
    }).toEqual({
      validStatus: 202,
      validBody: {
        captured: 2,
        events: ["github.pull_request.closed", "github.tracker.changed"],
      },
      otherRepoStatus: 401,
      ciphertextStatus: 401,
      insertCount: 2,
    });
  });

  it("accepts either the shared secret or the repository's own while unmoved, and keeps accepting a moved repository's own secret when another repository is not yet moved", async () => {
    const store = createWebhookStore([
      pendingRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
      movedRepoFixture(
        "r-other",
        "other/lib",
        "202",
        sealSecret(OTHER_SECRET, ENCRYPTION_KEY),
      ),
    ]);

    const acmeBody = pullRequestBody(101, "acme/app");
    const pendingShared = await deliverWebhook(store.pool, acmeBody, {
      "x-hub-signature-256": signedWith(acmeBody, SHARED_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-pending-shared",
    });
    const pendingOwn = await deliverWebhook(store.pool, acmeBody, {
      "x-hub-signature-256": signedWith(acmeBody, ACME_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-pending-own",
    });

    const otherBody = pullRequestBody(202, "other/lib");
    const movedOwn = await deliverWebhook(store.pool, otherBody, {
      "x-hub-signature-256": signedWith(otherBody, OTHER_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-moved-own",
    });
    const movedMismatched = await deliverWebhook(store.pool, otherBody, {
      "x-hub-signature-256": signedWith(otherBody, ACME_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-moved-mismatched",
    });

    expect({
      pendingShared: pendingShared.statusCode,
      pendingOwn: pendingOwn.statusCode,
      movedOwn: movedOwn.statusCode,
      movedMismatched: movedMismatched.statusCode,
      insertCount: store.eventInserts.length,
    }).toEqual({
      pendingShared: 202,
      pendingOwn: 202,
      movedOwn: 202,
      movedMismatched: 401,
      insertCount: 6,
    });
  });

  it("refuses deliveries signed with LORE_WEBHOOK_SECRET once every onboarded repository has its webhook marked moved while accepting each repository's own secret", async () => {
    const store = createWebhookStore([
      movedRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
      movedRepoFixture(
        "r-other",
        "other/lib",
        "202",
        sealSecret(OTHER_SECRET, ENCRYPTION_KEY),
      ),
    ]);

    const acmeBody = pullRequestBody(101, "acme/app");
    const sharedDelivery = await deliverWebhook(store.pool, acmeBody, {
      "x-hub-signature-256": signedWith(acmeBody, SHARED_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-retired-shared",
    });

    const pingBody = JSON.stringify({ zen: "Keep it simple" });
    const sharedPing = await deliverWebhook(store.pool, pingBody, {
      "x-hub-signature-256": signedWith(pingBody, SHARED_SECRET),
      "x-github-event": "ping",
      "x-github-delivery": "d-retired-ping",
    });

    const ownDelivery = await deliverWebhook(store.pool, acmeBody, {
      "x-hub-signature-256": signedWith(acmeBody, ACME_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-all-moved-own",
    });

    expect({
      sharedStatus: sharedDelivery.statusCode,
      pingStatus: sharedPing.statusCode,
      ownStatus: ownDelivery.statusCode,
      insertCount: store.eventInserts.length,
    }).toEqual({
      sharedStatus: 401,
      pingStatus: 401,
      ownStatus: 202,
      insertCount: 2,
    });
  });

  it("accepts a delivery signed with the repository's own secret when LORE_WEBHOOK_SECRET is unset and refuses an unknown secret", async () => {
    delete process.env.LORE_WEBHOOK_SECRET;
    const store = createWebhookStore([
      movedRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
    ]);

    const body = pullRequestBody(101, "acme/app");
    const ownDelivery = await deliverWebhook(store.pool, body, {
      "x-hub-signature-256": signedWith(body, ACME_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-no-shared-own",
    });
    const otherSecretDelivery = await deliverWebhook(store.pool, body, {
      "x-hub-signature-256": signedWith(body, OTHER_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-no-shared-other",
    });

    expect({
      ownStatus: ownDelivery.statusCode,
      otherSecretStatus: otherSecretDelivery.statusCode,
      insertCount: store.eventInserts.length,
    }).toEqual({
      ownStatus: 202,
      otherSecretStatus: 401,
      insertCount: 2,
    });
  });

  it("matches the repository by its id when the payload carries the id as a string", async () => {
    delete process.env.LORE_WEBHOOK_SECRET;
    const store = createWebhookStore([
      movedRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
    ]);

    const body = JSON.stringify({
      action: "closed",
      pull_request: { number: 7, merged: true },
      repository: { id: "101", full_name: "acme/app" },
    });
    const res = await deliverWebhook(store.pool, body, {
      "x-hub-signature-256": signedWith(body, ACME_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-string-id",
    });

    expect({
      status: res.statusCode,
      insertCount: store.eventInserts.length,
    }).toEqual({ status: 202, insertCount: 2 });
  });
});

describe("POST /api/webhook/github per-repository webhook secrets: refusals", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    delete process.env.LORE_DGRAPH_HTTP;
    process.env.LORE_WEBHOOK_SECRET = SHARED_SECRET;
    process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("refuses a delivery signed with LORE_WEBHOOK_SECRET for a repository marked moved while another repository is still pending", async () => {
    const store = createWebhookStore([
      movedRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
      pendingRepoFixture(
        "r-other",
        "other/lib",
        "202",
        sealSecret(OTHER_SECRET, ENCRYPTION_KEY),
      ),
    ]);

    const body = pullRequestBody(101, "acme/app");
    const res = await deliverWebhook(store.pool, body, {
      "x-hub-signature-256": signedWith(body, SHARED_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-moved-shared",
    });

    expect({
      status: res.statusCode,
      insertCount: store.eventInserts.length,
    }).toEqual({ status: 401, insertCount: 0 });
  });

  it("refuses a delivery signed with one repository's own secret that names another onboarded repository by full_name", async () => {
    const store = createWebhookStore([
      movedRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
      movedRepoFixture(
        "r-other",
        "other/lib",
        "202",
        sealSecret(OTHER_SECRET, ENCRYPTION_KEY),
      ),
    ]);

    const forged = pullRequestBody(101, "other/lib");
    const res = await deliverWebhook(store.pool, forged, {
      "x-hub-signature-256": signedWith(forged, ACME_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-forged-full-name",
    });

    expect({
      status: res.statusCode,
      insertCount: store.eventInserts.length,
    }).toEqual({ status: 401, insertCount: 0 });
  });

  it("refuses, and writes nothing, when the repository secret lookup errors", async () => {
    const eventInserts: unknown[][] = [];
    const pool = {
      query: (sql: unknown, params: unknown[] = []) => {
        if (String(sql).includes("INSERT INTO pipeline.events")) {
          eventInserts.push(params);

          return Promise.resolve({ rows: [], rowCount: 1 });
        }

        return Promise.reject(new Error("connection terminated"));
      },
    } as unknown as Pool;

    const body = pullRequestBody(101, "acme/app");
    const res = await deliverWebhook(pool, body, {
      "x-hub-signature-256": signedWith(body, SHARED_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-db-down",
    });

    expect({
      refused: res.statusCode >= 400,
      insertCount: eventInserts.length,
    }).toEqual({ refused: true, insertCount: 0 });
  });

  it("refuses, and writes nothing, a delivery signed with the repository's own secret when LORE_USER_TOKEN_ENCRYPTION_KEY is not the key it was sealed with", async () => {
    const store = createWebhookStore([
      movedRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
    ]);

    process.env.LORE_USER_TOKEN_ENCRYPTION_KEY =
      "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

    const body = pullRequestBody(101, "acme/app");
    const res = await deliverWebhook(store.pool, body, {
      "x-hub-signature-256": signedWith(body, ACME_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-wrong-key",
    });

    expect({
      status: res.statusCode,
      insertCount: store.eventInserts.length,
    }).toEqual({ status: 401, insertCount: 0 });
  });

  it("refuses, and writes nothing, a delivery signed with the repository's own secret when LORE_USER_TOKEN_ENCRYPTION_KEY is not set", async () => {
    const store = createWebhookStore([
      movedRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
    ]);

    delete process.env.LORE_USER_TOKEN_ENCRYPTION_KEY;

    const body = pullRequestBody(101, "acme/app");
    const res = await deliverWebhook(store.pool, body, {
      "x-hub-signature-256": signedWith(body, ACME_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-no-key",
    });

    expect({
      status: res.statusCode,
      insertCount: store.eventInserts.length,
    }).toEqual({ status: 401, insertCount: 0 });
  });

  it("refuses, and writes nothing, a delivery signed with a repository's own secret whose repository id is missing or not an id", async () => {
    const store = createWebhookStore([
      movedRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
    ]);
    const bodies = [
      { repository: { full_name: "acme/app" } },
      { repository: { id: { $eq: 101 }, full_name: "acme/app" } },
      { repository: { id: [101], full_name: "acme/app" } },
    ].map((payload) =>
      JSON.stringify({
        action: "closed",
        pull_request: { number: 7, merged: true },
        ...payload,
      }),
    );

    const statuses = [];

    for (const [index, body] of bodies.entries()) {
      const res = await deliverWebhook(store.pool, body, {
        "x-hub-signature-256": signedWith(body, ACME_SECRET),
        "x-github-event": "pull_request",
        "x-github-delivery": `d-bad-id-${index}`,
      });

      statuses.push(res.statusCode);
    }

    expect({
      statuses,
      insertCount: store.eventInserts.length,
    }).toEqual({ statuses: [401, 401, 401], insertCount: 0 });
  });
});

describe("POST /api/webhook/github keeps a repository's own secret to that repository", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    delete process.env.LORE_DGRAPH_HTTP;
    process.env.LORE_WEBHOOK_SECRET = SHARED_SECRET;
    process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("refuses a github_app_authorization revocation signed with a repository's own secret", async () => {
    const store = createWebhookStore([
      movedRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
    ]);
    const body = JSON.stringify({
      action: "revoked",
      sender: { id: 4242 },
      repository: { id: 101, full_name: "acme/app" },
    });

    const res = await deliverWebhook(store.pool, body, {
      "x-hub-signature-256": signedWith(body, ACME_SECRET),
      "x-github-event": "github_app_authorization",
      "x-github-delivery": "d-revocation-own-secret",
    });

    expect(res.statusCode).toBe(401);
  });

  it("refuses an installation event signed with a repository's own secret", async () => {
    const store = createWebhookStore([
      movedRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
    ]);
    const body = JSON.stringify({
      action: "deleted",
      installation: { id: 9 },
      repository: { id: 101, full_name: "acme/app" },
    });

    const res = await deliverWebhook(store.pool, body, {
      "x-hub-signature-256": signedWith(body, ACME_SECRET),
      "x-github-event": "installation",
      "x-github-delivery": "d-installation-own-secret",
    });

    expect(res.statusCode).toBe(401);
  });

  it("refuses a repository's own secret for a rename whose source is another onboarded repository", async () => {
    const store = createWebhookStore([
      movedRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
      movedRepoFixture(
        "r-other",
        "other/lib",
        "202",
        sealSecret(OTHER_SECRET, ENCRYPTION_KEY),
      ),
    ]);
    const body = JSON.stringify({
      action: "renamed",
      changes: { repository: { name: { from: "Lib" } } },
      repository: { id: 101, full_name: "other/taken-over" },
    });

    const res = await deliverWebhook(store.pool, body, {
      "x-hub-signature-256": signedWith(body, ACME_SECRET),
      "x-github-event": "repository",
      "x-github-delivery": "d-rename-forgery",
    });

    expect(res.statusCode).toBe(401);
  });

  it("refuses a repository's own secret for a rename whose source is not that repository's stored name", async () => {
    const store = createWebhookStore([
      movedRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
    ]);
    const body = JSON.stringify({
      action: "renamed",
      changes: { repository: { name: { from: "someone-elses-mirror" } } },
      repository: { id: 101, full_name: "acme/taken-over" },
    });

    const res = await deliverWebhook(store.pool, body, {
      "x-hub-signature-256": signedWith(body, ACME_SECRET),
      "x-github-event": "repository",
      "x-github-delivery": "d-rename-foreign-source",
    });

    expect(res.statusCode).toBe(401);
  });

  it("accepts a repository's own secret for the rename of that repository from its stored name", async () => {
    const store = createWebhookStore([
      movedRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
    ]);
    const body = JSON.stringify({
      action: "renamed",
      changes: { repository: { name: { from: "App" } } },
      repository: { id: 101, full_name: "acme/renamed" },
    });

    const res = await deliverWebhook(store.pool, body, {
      "x-hub-signature-256": signedWith(body, ACME_SECRET),
      "x-github-event": "repository",
      "x-github-delivery": "d-rename-own",
    });

    expect(res.statusCode).toBe(202);
  });

  it("refuses a repository's own secret for a delivery whose full name is another repository's in a different letter case", async () => {
    const store = createWebhookStore([
      movedRepoFixture(
        "r-acme",
        "acme/app",
        "101",
        sealSecret(ACME_SECRET, ENCRYPTION_KEY),
      ),
      movedRepoFixture(
        "r-other",
        "other/lib",
        "202",
        sealSecret(OTHER_SECRET, ENCRYPTION_KEY),
      ),
    ]);
    const body = pullRequestBody(101, "Other/Lib");

    const res = await deliverWebhook(store.pool, body, {
      "x-hub-signature-256": signedWith(body, ACME_SECRET),
      "x-github-event": "pull_request",
      "x-github-delivery": "d-case-forgery",
    });

    expect(res.statusCode).toBe(401);
  });
});

function pendingRepoFixture(
  id: string,
  fullName: string,
  githubId: string,
  webhookSecret: string | null,
): RepoFixture {
  return {
    ...repoIdentity(id, fullName, githubId),
    webhook_secret: webhookSecret,
    webhook_moved: false,
  };
}

function movedRepoFixture(
  id: string,
  fullName: string,
  githubId: string,
  webhookSecret: string | null,
): RepoFixture {
  return {
    ...repoIdentity(id, fullName, githubId),
    webhook_secret: webhookSecret,
    webhook_moved: true,
  };
}

function repoIdentity(id: string, fullName: string, githubId: string) {
  const [owner, name] = fullName.split("/");

  return { id, owner, name, full_name: fullName, github_id: githubId };
}

function createWebhookStore(repos: RepoFixture[]) {
  const eventInserts: unknown[][] = [];
  const pool = {
    query: (sql: unknown, params: unknown[] = []) =>
      Promise.resolve(handleSql(repos, eventInserts, String(sql), params)),
  } as unknown as Pool;

  return { pool, eventInserts };
}

function handleSql(
  repos: RepoFixture[],
  eventInserts: unknown[][],
  sql: string,
  params: unknown[],
) {
  if (sql.includes("INSERT INTO pipeline.events")) {
    eventInserts.push(params);

    return { rows: [], rowCount: 1 };
  }

  const matched = findRepoByParam(repos, params);

  if (matched) {
    return { rows: [rowWithAliases(matched)], rowCount: 1 };
  }

  if (isRepoMoveCheck(sql)) {
    return repoMoveRows(repos, sql);
  }

  return { rows: [], rowCount: 0 };
}

function findRepoByParam(
  repos: RepoFixture[],
  params: unknown[],
): RepoFixture | undefined {
  const paramStrings = params.map(String);

  return repos.find((repo) => paramStrings.includes(repo.github_id));
}

function isRepoMoveCheck(sql: string): boolean {
  return sql.includes("lore.repos") || sql.includes("webhook_moved");
}

function repoMoveRows(repos: RepoFixture[], sql: string) {
  if (/\bcount\s*\(/i.test(sql)) {
    return countMoveRow(repos, sql);
  }

  if (/\bbool_and\s*\(/i.test(sql)) {
    const movedCount = repos.filter((repo) => repo.webhook_moved).length;

    return {
      rows: [
        {
          all_moved: repos.length > 0 && movedCount === repos.length,
          total: repos.length,
        },
      ],
      rowCount: 1,
    };
  }

  const matching = /\bwhere\b/i.test(sql)
    ? repos.filter((repo) => !repo.webhook_moved)
    : repos;

  return { rows: matching.map(rowWithAliases), rowCount: matching.length };
}

function countMoveRow(repos: RepoFixture[], sql: string) {
  const total = repos.length;
  const moved = repos.filter((repo) => repo.webhook_moved).length;
  const pending = total - moved;

  return {
    rows: [
      {
        total,
        count: /\bwhere\b/i.test(sql) ? pending : total,
        moved,
        moved_count: moved,
        pending,
        unmoved: pending,
        unmoved_count: pending,
        all_moved: total > 0 && pending === 0,
      },
    ],
    rowCount: 1,
  };
}

function rowWithAliases(repo: RepoFixture): Record<string, unknown> {
  return {
    ...repo,
    webhook_secret_encrypted: repo.webhook_secret,
    encrypted_secret: repo.webhook_secret,
    secret_encrypted: repo.webhook_secret,
    secret: repo.webhook_secret,
  };
}

function deliverWebhook(
  pool: Pool,
  body: string,
  headers: Record<string, string>,
) {
  return buildServer(() => pool).inject({
    method: "POST",
    url: "/api/webhook/github",
    headers,
    payload: body,
  });
}

function signedWith(body: string, secret: string): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

function pullRequestBody(repoId: number, fullName: string): string {
  return JSON.stringify({
    action: "closed",
    pull_request: { number: 7, merged: true },
    repository: { id: repoId, full_name: fullName },
  });
}
