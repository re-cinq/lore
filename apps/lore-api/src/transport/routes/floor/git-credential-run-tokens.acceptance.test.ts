import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import {
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

const INSTALLED_AT = new Date("2026-11-25T10:00:00.000Z");
const FLOOR_TOKEN = "floor-shared-token";
const FLOOR_URL = "http://floor.test";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

interface RecordedRunStart {
  runId: string;
  startKind: "person" | "event" | "schedule";
  actorGithubId: string | null;
  githubRepoId: string;
}

interface RepoConfig {
  githubId: string;
  settings?: Record<string, unknown> | string | null;
}

type FloorRunOutcome =
  | { kind: "run"; finishedAt: string | null; outcome: string | null }
  | { kind: "missing" }
  | { kind: "error" };

type FloorVisitOutcome =
  | { kind: "visit"; runId: string; report: Record<string, unknown> | null }
  | { kind: "missing" };

interface MintedTokenBody {
  permissions?: Record<string, string>;
  repository_ids?: number[];
  repositories?: string[];
  hasRepositoriesKey: boolean;
}

describe("POST /api/floor/git-credential run token scoping, review_below_write, and liveness (FR-184, FR-188, FR-189, FR-211, FR-212, FR-214)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.FLOOR_GIT_CREDENTIAL_TOKEN = FLOOR_TOKEN;
    process.env.FLOOR_API_URL = FLOOR_URL;
    process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
    process.env.GITHUB_APP_INSTALLATION_ID = "42";
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("issues a read-only token without cancelling when an event run's author is below write and review_below_write is true, while refusing other cases", async () => {
    const harness = await createHarness({
      repos: {
        "acme/app": {
          githubId: "2002",
          settings: { review_below_write: true },
        },
        "acme/strict": {
          githubId: "2003",
          settings: { review_below_write: "true" },
        },
      },
      runStarts: [
        {
          runId: "run-event-reader",
          startKind: "event",
          actorGithubId: "789",
          githubRepoId: "2002",
        },
        {
          runId: "run-event-anonymous",
          startKind: "event",
          actorGithubId: null,
          githubRepoId: "2002",
        },
        {
          runId: "run-event-writer",
          startKind: "event",
          actorGithubId: "456",
          githubRepoId: "2002",
        },
        {
          runId: "run-person-reader",
          startKind: "person",
          actorGithubId: "789",
          githubRepoId: "2002",
        },
        {
          runId: "run-event-strict",
          startKind: "event",
          actorGithubId: "789",
          githubRepoId: "2003",
        },
      ],
      visitsById: {
        "visit-event-reader": {
          kind: "visit",
          runId: "run-event-reader",
          report: null,
        },
        "visit-event-anonymous": {
          kind: "visit",
          runId: "run-event-anonymous",
          report: null,
        },
        "visit-event-writer": {
          kind: "visit",
          runId: "run-event-writer",
          report: null,
        },
        "visit-person-reader": {
          kind: "visit",
          runId: "run-person-reader",
          report: null,
        },
        "visit-event-strict": {
          kind: "visit",
          runId: "run-event-strict",
          report: null,
        },
      },
      usersById: { "456": "bob", "789": "carol" },
      permissionsByLogin: { bob: "write", carol: "read" },
    });

    const eventReader = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-event-reader",
      visitId: "visit-event-reader",
    });
    const eventAnonymous = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-event-anonymous",
      visitId: "visit-event-anonymous",
    });
    const eventWriter = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-event-writer",
      visitId: "visit-event-writer",
    });
    const personReader = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-person-reader",
      visitId: "visit-person-reader",
    });
    const eventStrict = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/strict",
      access: "write",
      runId: "run-event-strict",
      visitId: "visit-event-strict",
    });

    expect({
      eventReaderStatus: eventReader.statusCode,
      eventAnonymousStatus: eventAnonymous.statusCode,
      eventWriterStatus: eventWriter.statusCode,
      personReaderStatus: personReader.statusCode,
      personReaderBody: personReader.result,
      eventStrictStatus: eventStrict.statusCode,
      eventStrictBody: eventStrict.result,
      mintedPermissions: harness.mintedBodies.map((entry) => entry.permissions),
      auditedMints: harness.auditedMints,
      cancelledRuns: harness.cancelledRuns,
    }).toEqual({
      eventReaderStatus: 200,
      eventAnonymousStatus: 200,
      eventWriterStatus: 200,
      personReaderStatus: 403,
      personReaderBody: { error: "starter_below_write" },
      eventStrictStatus: 403,
      eventStrictBody: { error: "starter_below_write" },
      mintedPermissions: [
        { contents: "read", metadata: "read" },
        { contents: "read", metadata: "read" },
        {
          contents: "write",
          pull_requests: "write",
          issues: "write",
          workflows: "write",
          metadata: "read",
        },
      ],
      auditedMints: [
        { repo: "acme/app", actor: "floor", payload: { access: "read" } },
        { repo: "acme/app", actor: "floor", payload: { access: "read" } },
        { repo: "acme/app", actor: "floor", payload: { access: "write" } },
      ],
      cancelledRuns: ["run-person-reader", "run-event-strict"],
    });
  });

  it("issues the requested access for a schedule-started run without asking GitHub for any user permission, scoped to the run's repository", async () => {
    const harness = await createHarness({
      runStarts: [
        {
          runId: "run-schedule",
          startKind: "schedule",
          actorGithubId: null,
          githubRepoId: "2002",
        },
      ],
      visitsById: {
        "visit-schedule": {
          kind: "visit",
          runId: "run-schedule",
          report: null,
        },
      },
    });

    const writeAnswer = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-schedule",
      visitId: "visit-schedule",
    });
    const readAnswer = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "read",
      runId: "run-schedule",
      visitId: "visit-schedule",
    });

    expect({
      writeStatus: writeAnswer.statusCode,
      readStatus: readAnswer.statusCode,
      userLookups: harness.userLookups,
      permissionChecks: harness.permissionChecks,
      mintedBodies: harness.mintedBodies,
      cancelledRuns: harness.cancelledRuns,
    }).toEqual({
      writeStatus: 200,
      readStatus: 200,
      userLookups: [],
      permissionChecks: [],
      mintedBodies: [
        {
          permissions: {
            contents: "write",
            pull_requests: "write",
            issues: "write",
            workflows: "write",
            metadata: "read",
          },
          repository_ids: [2002],
          repositories: undefined,
          hasRepositoriesKey: false,
        },
        {
          permissions: { contents: "read", metadata: "read" },
          repository_ids: [2002],
          repositories: undefined,
          hasRepositoriesKey: false,
        },
      ],
      cancelledRuns: [],
    });
  });

  it("scopes every installation token to the run's single repository by numeric id and refuses 403 run_repo_mismatch when the run's recorded repository differs", async () => {
    const harness = await createHarness({
      runStarts: [
        {
          runId: "run-person",
          startKind: "person",
          actorGithubId: "123",
          githubRepoId: "2002",
        },
        {
          runId: "run-event",
          startKind: "event",
          actorGithubId: "123",
          githubRepoId: "2002",
        },
        {
          runId: "run-mismatch-person",
          startKind: "person",
          actorGithubId: "123",
          githubRepoId: "9999",
        },
        {
          runId: "run-mismatch-schedule",
          startKind: "schedule",
          actorGithubId: null,
          githubRepoId: "9999",
        },
      ],
      visitsById: {
        "visit-person": { kind: "visit", runId: "run-person", report: null },
        "visit-event": { kind: "visit", runId: "run-event", report: null },
        "visit-mismatch-person": {
          kind: "visit",
          runId: "run-mismatch-person",
          report: null,
        },
        "visit-mismatch-schedule": {
          kind: "visit",
          runId: "run-mismatch-schedule",
          report: null,
        },
      },
      usersById: { "123": "alice" },
      permissionsByLogin: { alice: "write" },
    });

    const personAnswer = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-person",
      visitId: "visit-person",
    });
    const eventAnswer = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-event",
      visitId: "visit-event",
    });
    const withoutRun = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "read",
    });
    const mismatchPerson = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-mismatch-person",
      visitId: "visit-mismatch-person",
    });
    const mismatchSchedule = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-mismatch-schedule",
      visitId: "visit-mismatch-schedule",
    });

    expect({
      personStatus: personAnswer.statusCode,
      eventStatus: eventAnswer.statusCode,
      withoutRunStatus: withoutRun.statusCode,
      mismatchPersonStatus: mismatchPerson.statusCode,
      mismatchPersonBody: mismatchPerson.result,
      mismatchScheduleStatus: mismatchSchedule.statusCode,
      mismatchScheduleBody: mismatchSchedule.result,
      mintedRepos: harness.mintedBodies.map((entry) => ({
        repository_ids: entry.repository_ids,
        hasRepositoriesKey: entry.hasRepositoriesKey,
      })),
      permissionChecks: harness.permissionChecks,
      floorRunReads: harness.floorRunReads,
      cancelledRuns: harness.cancelledRuns,
    }).toEqual({
      personStatus: 200,
      eventStatus: 200,
      withoutRunStatus: 200,
      mismatchPersonStatus: 403,
      mismatchPersonBody: { error: "run_repo_mismatch" },
      mismatchScheduleStatus: 403,
      mismatchScheduleBody: { error: "run_repo_mismatch" },
      mintedRepos: [
        { repository_ids: [2002], hasRepositoriesKey: false },
        { repository_ids: [2002], hasRepositoriesKey: false },
        { repository_ids: [2002], hasRepositoriesKey: false },
      ],
      permissionChecks: ["acme/app:alice", "acme/app:alice"],
      floorRunReads: ["run-person", "run-event"],
      cancelledRuns: [],
    });
  });

  it("refuses 403 run_not_active without minting or cancelling when the floor has no run or the run has finished", async () => {
    const harness = await createHarness({
      runStarts: [
        {
          runId: "run-finished",
          startKind: "person",
          actorGithubId: "789",
          githubRepoId: "2002",
        },
        {
          runId: "run-cancelled",
          startKind: "person",
          actorGithubId: "789",
          githubRepoId: "2002",
        },
        {
          runId: "run-missing",
          startKind: "person",
          actorGithubId: "789",
          githubRepoId: "2002",
        },
        {
          runId: "run-floor-error",
          startKind: "person",
          actorGithubId: "789",
          githubRepoId: "2002",
        },
      ],
      runsById: {
        "run-finished": {
          kind: "run",
          finishedAt: "2026-11-25T10:05:00.000Z",
          outcome: "succeeded",
        },
        "run-cancelled": {
          kind: "run",
          finishedAt: "2026-11-25T10:05:00.000Z",
          outcome: "cancelled",
        },
        "run-missing": { kind: "missing" },
        "run-floor-error": { kind: "error" },
      },
      usersById: { "789": "carol" },
      permissionsByLogin: { carol: "read" },
    });

    const finished = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-finished",
      visitId: "visit-1",
    });
    const cancelled = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-cancelled",
      visitId: "visit-1",
    });
    const missing = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-missing",
      visitId: "visit-1",
    });
    const floorError = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-floor-error",
      visitId: "visit-1",
    });
    const unrecorded = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-never-recorded",
      visitId: "visit-1",
    });

    expect({
      finishedStatus: finished.statusCode,
      finishedBody: finished.result,
      cancelledStatus: cancelled.statusCode,
      cancelledBody: cancelled.result,
      missingStatus: missing.statusCode,
      missingBody: missing.result,
      floorErrorStatus: floorError.statusCode,
      unrecordedStatus: unrecorded.statusCode,
      unrecordedBody: unrecorded.result,
      floorRunReads: harness.floorRunReads,
      floorVisitReads: harness.floorVisitReads,
      permissionChecks: harness.permissionChecks,
      mintedBodies: harness.mintedBodies,
      auditedMints: harness.auditedMints,
      cancelledRuns: harness.cancelledRuns,
    }).toEqual({
      finishedStatus: 403,
      finishedBody: { error: "run_not_active" },
      cancelledStatus: 403,
      cancelledBody: { error: "run_not_active" },
      missingStatus: 403,
      missingBody: { error: "run_not_active" },
      floorErrorStatus: 500,
      unrecordedStatus: 403,
      unrecordedBody: { error: "run_start_unknown" },
      floorRunReads: [
        "run-finished",
        "run-cancelled",
        "run-missing",
        "run-floor-error",
      ],
      floorVisitReads: [],
      permissionChecks: [],
      mintedBodies: [],
      auditedMints: [],
      cancelledRuns: [],
    });
  });

  it("refuses 403 visit_ended without minting or cancelling when the visit is missing, has reported, or belongs to another run, and allows an open visit or omitted visitId", async () => {
    const harness = await createHarness({
      runStarts: [
        {
          runId: "run-open-reader",
          startKind: "person",
          actorGithubId: "789",
          githubRepoId: "2002",
        },
        {
          runId: "run-open-writer",
          startKind: "person",
          actorGithubId: "123",
          githubRepoId: "2002",
        },
      ],
      visitsById: {
        "visit-reported": {
          kind: "visit",
          runId: "run-open-reader",
          report: { outcome: "succeeded", items: {} },
        },
        "visit-missing": { kind: "missing" },
        "visit-other-run": {
          kind: "visit",
          runId: "run-other",
          report: null,
        },
        "visit-open": {
          kind: "visit",
          runId: "run-open-writer",
          report: null,
        },
      },
      usersById: { "123": "alice", "789": "carol" },
      permissionsByLogin: { alice: "write", carol: "read" },
    });

    const reported = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-open-reader",
      visitId: "visit-reported",
    });
    const missing = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-open-writer",
      visitId: "visit-missing",
    });
    const otherRun = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-open-writer",
      visitId: "visit-other-run",
    });
    const openVisit = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-open-writer",
      visitId: "visit-open",
    });
    const omittedVisit = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-open-writer",
    });
    const omittedRun = await requestCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "read",
      visitId: "visit-reported",
    });

    expect({
      reportedStatus: reported.statusCode,
      reportedBody: reported.result,
      missingStatus: missing.statusCode,
      missingBody: missing.result,
      otherRunStatus: otherRun.statusCode,
      otherRunBody: otherRun.result,
      openVisitStatus: openVisit.statusCode,
      omittedVisitStatus: omittedVisit.statusCode,
      omittedRunStatus: omittedRun.statusCode,
      floorRunReads: harness.floorRunReads,
      floorVisitReads: harness.floorVisitReads,
      permissionChecks: harness.permissionChecks,
      mintedRepoIds: harness.mintedBodies.map((entry) => entry.repository_ids),
      cancelledRuns: harness.cancelledRuns,
    }).toEqual({
      reportedStatus: 403,
      reportedBody: { error: "visit_ended" },
      missingStatus: 403,
      missingBody: { error: "visit_ended" },
      otherRunStatus: 403,
      otherRunBody: { error: "visit_ended" },
      openVisitStatus: 200,
      omittedVisitStatus: 200,
      omittedRunStatus: 200,
      floorRunReads: [
        "run-open-reader",
        "run-open-writer",
        "run-open-writer",
        "run-open-writer",
        "run-open-writer",
      ],
      floorVisitReads: [
        "visit-reported",
        "visit-missing",
        "visit-other-run",
        "visit-open",
      ],
      permissionChecks: ["acme/app:alice", "acme/app:alice"],
      mintedRepoIds: [[2002], [2002], [2002]],
      cancelledRuns: [],
    });
  });
});

async function requestCredential(
  server: ReturnType<typeof buildServer>,
  payload: {
    repoUrl: string;
    access: "read" | "write";
    runId?: string;
    visitId?: string;
  },
) {
  return server.inject({
    method: "POST",
    url: "/api/floor/git-credential",
    headers: { authorization: `Bearer ${FLOOR_TOKEN}` },
    payload,
  });
}

async function createHarness(options: {
  repos?: Record<string, RepoConfig>;
  runStarts: RecordedRunStart[];
  runsById?: Record<string, FloorRunOutcome>;
  visitsById?: Record<string, FloorVisitOutcome>;
  usersById?: Record<string, string>;
  permissionsByLogin?: Record<string, string>;
}) {
  const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

  await installations.upsert({
    installationId: "42",
    accountLogin: "acme",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });

  const repos = options.repos ?? { "acme/app": { githubId: "2002" } };
  const auditedMints: Array<{ repo: string; actor: string; payload: unknown }> =
    [];
  const pool = createPool({
    installations,
    repos,
    runStarts: options.runStarts,
    auditedMints,
  });
  const userLookups: string[] = [];
  const permissionChecks: string[] = [];
  const mintedBodies: MintedTokenBody[] = [];
  const floorRunReads: string[] = [];
  const floorVisitReads: string[] = [];
  const cancelledRuns: string[] = [];

  globalThis.fetch = createFetch({
    repos,
    runsById: options.runsById ?? {},
    visitsById: options.visitsById ?? {},
    usersById: options.usersById ?? {},
    permissionsByLogin: options.permissionsByLogin ?? {},
    userLookups,
    permissionChecks,
    mintedBodies,
    floorRunReads,
    floorVisitReads,
    cancelledRuns,
  });

  return {
    server: buildServer(() => pool as never),
    userLookups,
    permissionChecks,
    mintedBodies,
    auditedMints,
    floorRunReads,
    floorVisitReads,
    cancelledRuns,
  };
}

function createPool(options: {
  installations: InMemoryGithubInstallations;
  repos: Record<string, RepoConfig>;
  runStarts: RecordedRunStart[];
  auditedMints: Array<{ repo: string; actor: string; payload: unknown }>;
}) {
  const pool = makePool();

  pool.query.mockImplementation((rawSql: string, params: unknown[] = []) =>
    queryFakePool(options, String(rawSql), params),
  );

  return pool;
}

async function queryFakePool(
  options: {
    installations: InMemoryGithubInstallations;
    repos: Record<string, RepoConfig>;
    runStarts: RecordedRunStart[];
    auditedMints: Array<{ repo: string; actor: string; payload: unknown }>;
  },
  sql: string,
  params: unknown[],
) {
  if (sql.includes("lore.github_installations")) {
    return queryInstallationRow(options.installations, params);
  }

  if (sql.includes("lore.run_starts")) {
    return queryRunStartRow(options.runStarts, params);
  }

  if (sql.includes("lore.repos")) {
    return queryRepoRow(options.repos, params);
  }

  if (sql.includes("pipeline.audit_log")) {
    return recordAuditInsert(options.auditedMints, params);
  }

  return { rows: [], rowCount: 0 };
}

async function queryInstallationRow(
  installations: InMemoryGithubInstallations,
  params: unknown[],
) {
  const row = await installations.findByAccount(String(params[0] ?? ""));

  return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
}

function queryRunStartRow(runStarts: RecordedRunStart[], params: unknown[]) {
  const runId = String(params[0] ?? "");
  const found = runStarts.find((entry) => entry.runId === runId);

  if (!found) {
    return { rows: [], rowCount: 0 };
  }

  return {
    rows: [
      {
        run_id: found.runId,
        start_kind: found.startKind,
        actor_github_id: found.actorGithubId,
        github_repo_id: found.githubRepoId,
        created_at: INSTALLED_AT,
      },
    ],
    rowCount: 1,
  };
}

function queryRepoRow(repos: Record<string, RepoConfig>, params: unknown[]) {
  const fullName = String(params[0] ?? "").toLowerCase();
  const matched = Object.entries(repos).find(
    ([name]) => name.toLowerCase() === fullName,
  );

  if (!matched) {
    return { rows: [], rowCount: 0 };
  }

  const [, repo] = matched;

  return {
    rows: [
      {
        found: 1,
        github_id: repo.githubId,
        id_count: 1,
        settings: repo.settings ?? null,
      },
    ],
    rowCount: 1,
  };
}

function recordAuditInsert(
  auditedMints: Array<{ repo: string; actor: string; payload: unknown }>,
  params: unknown[],
) {
  auditedMints.push({
    repo: String(params[0] ?? ""),
    actor: String(params[1] ?? ""),
    payload: JSON.parse(String(params[2] ?? "{}")),
  });

  return { rows: [], rowCount: 1 };
}

function createFetch(options: {
  repos: Record<string, RepoConfig>;
  runsById: Record<string, FloorRunOutcome>;
  visitsById: Record<string, FloorVisitOutcome>;
  usersById: Record<string, string>;
  permissionsByLogin: Record<string, string>;
  userLookups: string[];
  permissionChecks: string[];
  mintedBodies: MintedTokenBody[];
  floorRunReads: string[];
  floorVisitReads: string[];
  cancelledRuns: string[];
}): typeof fetch {
  return async (input, init) => {
    const req = await readFetchRequest(input, init);
    const url = new URL(req.url);

    if (url.origin === FLOOR_URL) {
      return handleFloor(url, req.method, options);
    }

    if (url.hostname === "api.github.com") {
      return handleGithub(url, req.method, req.bodyText, options);
    }

    return new Response("not found", { status: 404 });
  };
}

async function readFetchRequest(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Promise<{ url: string; method: string; bodyText: string }> {
  if (input instanceof Request) {
    return readRequestObject(input, init);
  }

  return {
    url: String(input),
    method: (init?.method ?? "GET").toUpperCase(),
    bodyText: typeof init?.body === "string" ? init.body : "",
  };
}

async function readRequestObject(
  request: Request,
  init: RequestInit | undefined,
): Promise<{ url: string; method: string; bodyText: string }> {
  return {
    url: request.url,
    method: (init?.method ?? request.method).toUpperCase(),
    bodyText: await request.clone().text(),
  };
}

function handleFloor(
  url: URL,
  method: string,
  options: {
    runsById: Record<string, FloorRunOutcome>;
    visitsById: Record<string, FloorVisitOutcome>;
    floorRunReads: string[];
    floorVisitReads: string[];
    cancelledRuns: string[];
  },
): Response {
  if (method === "POST") {
    return handleFloorCancel(url, options.cancelledRuns);
  }

  if (method !== "GET") {
    return jsonResponse({ title: "Not Found", status: 404 }, 404);
  }

  const runMatch = /^\/assembly-runs\/([^/]+)$/.exec(url.pathname);

  if (runMatch) {
    return handleFloorRunGet(runMatch[1], options);
  }

  const visitMatch = /^\/station-runs\/([^/]+)$/.exec(url.pathname);

  return visitMatch
    ? handleFloorVisitGet(visitMatch[1], options)
    : jsonResponse({ title: "Not Found", status: 404 }, 404);
}

function handleFloorCancel(url: URL, cancelledRuns: string[]): Response {
  const cancelMatch = /^\/assembly-runs\/([^/]+)\/cancel$/.exec(url.pathname);

  if (!cancelMatch) {
    return jsonResponse({ title: "Not Found", status: 404 }, 404);
  }
  cancelledRuns.push(cancelMatch[1]);

  return jsonResponse({ id: cancelMatch[1] });
}

function handleFloorRunGet(
  runId: string,
  options: {
    runsById: Record<string, FloorRunOutcome>;
    floorRunReads: string[];
  },
): Response {
  options.floorRunReads.push(runId);
  const configured = options.runsById[runId] ?? {
    kind: "run",
    finishedAt: null,
    outcome: null,
  };

  if (configured.kind === "missing") {
    return jsonResponse({ title: "Not Found", status: 404 }, 404);
  }

  if (configured.kind === "error") {
    return jsonResponse({ title: "Internal Server Error", status: 500 }, 500);
  }

  return jsonResponse({
    run: {
      id: runId,
      lineId: "code-review",
      lineHash: "h1",
      repo: "github.com/acme/app",
      subjectKey: null,
      startItems: {},
      outcome: configured.outcome,
      reason: null,
      createdAt: "2026-11-25T10:00:00.000Z",
      finishedAt: configured.finishedAt,
    },
    bag: {},
  });
}

function handleFloorVisitGet(
  visitId: string,
  options: {
    visitsById: Record<string, FloorVisitOutcome>;
    floorVisitReads: string[];
  },
): Response {
  options.floorVisitReads.push(visitId);
  const configured = options.visitsById[visitId] ?? { kind: "missing" };

  if (configured.kind === "missing") {
    return jsonResponse({ title: "Not Found", status: 404 }, 404);
  }

  return jsonResponse({
    id: visitId,
    runId: configured.runId,
    nodeId: "review",
    iteration: 1,
    stationHash: null,
    agentDefinitionHash: null,
    brief: { needs: {}, writes: [], prompt: "" },
    report: configured.report,
    worker: null,
    requestedBy: null,
    branch: null,
    deadline: null,
    openedAt: "2026-11-25T10:00:00.000Z",
    finishedAt: configured.report ? "2026-11-25T10:02:00.000Z" : null,
    resumedFrom: null,
    agentSettings: null,
    cost: null,
  });
}

function handleGithub(
  url: URL,
  method: string,
  bodyText: string,
  options: {
    repos: Record<string, RepoConfig>;
    usersById: Record<string, string>;
    permissionsByLogin: Record<string, string>;
    userLookups: string[];
    permissionChecks: string[];
    mintedBodies: MintedTokenBody[];
  },
): Response {
  const tokenReply = handleAccessTokenMint(
    url,
    method,
    bodyText,
    options.mintedBodies,
  );

  if (tokenReply) {
    return tokenReply;
  }

  return handleGithubReads(url, method, options);
}

function handleAccessTokenMint(
  url: URL,
  method: string,
  bodyText: string,
  mintedBodies: MintedTokenBody[],
): Response | null {
  if (
    method !== "POST" ||
    !/\/app\/installations\/\d+\/access_tokens/.test(url.pathname)
  ) {
    return null;
  }

  const body = bodyText
    ? (JSON.parse(bodyText) as {
        permissions?: Record<string, string>;
        repository_ids?: number[];
        repositories?: string[];
      })
    : {};

  if (body.permissions) {
    mintedBodies.push({
      permissions: body.permissions,
      repository_ids: body.repository_ids,
      repositories: body.repositories,
      hasRepositoriesKey: "repositories" in body,
    });
  }

  return jsonResponse(
    { token: "ghs_inst_42", expires_at: "2099-01-01T00:00:00Z" },
    201,
  );
}

function handleGithubReads(
  url: URL,
  method: string,
  options: {
    repos: Record<string, RepoConfig>;
    usersById: Record<string, string>;
    permissionsByLogin: Record<string, string>;
    userLookups: string[];
    permissionChecks: string[];
  },
): Response {
  if (method !== "GET") {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  return (
    handleRepoRead(url, options.repos) ??
    handleUserRead(url, options.usersById, options.userLookups) ??
    handlePermissionRead(url, options) ??
    jsonResponse({ message: "Not Found" }, 404)
  );
}

function handleRepoRead(
  url: URL,
  repos: Record<string, RepoConfig>,
): Response | null {
  const repoMatch = /^\/repos\/([^/]+)\/([^/]+)$/.exec(url.pathname);

  if (!repoMatch) {
    return null;
  }

  const fullName = `${repoMatch[1]}/${repoMatch[2]}`;
  const matched = Object.entries(repos).find(
    ([name]) => name.toLowerCase() === fullName.toLowerCase(),
  );

  if (!matched) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  const [, repo] = matched;

  return jsonResponse({
    id: Number(repo.githubId),
    name: repoMatch[2],
    full_name: fullName,
    owner: { id: 2001, login: repoMatch[1] },
    default_branch: "main",
  });
}

function handleUserRead(
  url: URL,
  usersById: Record<string, string>,
  userLookups: string[],
): Response | null {
  const userMatch = /^\/user\/(\d+)$/.exec(url.pathname);

  if (!userMatch) {
    return null;
  }
  userLookups.push(userMatch[1]);
  const login = usersById[userMatch[1]];

  return login
    ? jsonResponse({ id: Number(userMatch[1]), login })
    : jsonResponse({ message: "Not Found" }, 404);
}

function handlePermissionRead(
  url: URL,
  options: {
    permissionsByLogin: Record<string, string>;
    permissionChecks: string[];
  },
): Response | null {
  const permMatch =
    /^\/repos\/([^/]+\/[^/]+)\/collaborators\/([^/]+)\/permission$/.exec(
      url.pathname,
    );

  if (!permMatch) {
    return null;
  }
  options.permissionChecks.push(`${permMatch[1]}:${permMatch[2]}`);

  return jsonResponse({
    permission: options.permissionsByLogin[permMatch[2]] ?? "none",
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
