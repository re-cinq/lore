// Decides a credential request by how its run was started: lore-api's own record of the start, or the floor's word for a run of the floor's own schedule.
import { reviewBelowWriteOn } from "@re-cinq/lore-shared/loops/review-below-write.js";
import { floorRepoOf } from "@re-cinq/lore-shared/floor/floor-items.js";
import {
  refuse403,
  type FloorGitCredentialRequest,
  type FloorGitCredentialResult,
} from "./git-credential-body.js";
import type {
  Access,
  FloorGitCredentialDeps,
  RecordedRunStart,
  RepoRecord,
} from "./git-credential-deps.js";

export interface StarterCheckContext {
  deps: FloorGitCredentialDeps;
  repo: string;
  body: FloorGitCredentialRequest;
  record: RepoRecord | null;
}

/** The access a request is given, and the floor's schedule when the run was taken as schedule-started on the floor's word. */
export interface Allowed {
  access: Access;
  floorSchedule?: string;
}

/** Checks a run in order: its start is recorded (FR-219) or the floor says its own schedule started it (`specs/visit-gateway-token` FR-051), names this repository (FR-184), is active (FR-188), its visit has not ended (FR-189), then its starter (FR-081, FR-082, FR-210, FR-211, FR-213). Without a start reader it lets the request through and logs the repository. */
export async function starterGate(
  ctx: StarterCheckContext,
): Promise<FloorGitCredentialResult | Allowed> {
  const { runId } = ctx.body;

  if (!ctx.deps.runStart) {
    console.warn(
      `[git-credential] no run start reader for ${ctx.repo}; starter unchecked`,
    );

    return { access: ctx.body.access };
  }
  const start = await ctx.deps.runStart(runId);

  if (!start) {
    return unrecordedRunGate(ctx, runId);
  }
  const runDenied = await runAndVisitRefusal(ctx, runId, start);

  return runDenied ?? checkStarterWrite(ctx, runId, start);
}

/** A run lore-api did not start is one of the floor's own schedules', or one nobody vouches for. The floor's word is taken for `schedule` alone, and only for the repository the floor's own record of the run names; such a run gets what a schedule start lore-api recorded gets, the access asked for. */
async function unrecordedRunGate(
  ctx: StarterCheckContext,
  runId: string,
): Promise<FloorGitCredentialResult | Allowed> {
  const { start, access } = ctx.body;

  if (start?.kind !== "schedule" || !ctx.deps.runRepo) {
    return refuse403("run_start_unknown");
  }
  const denied =
    (await floorRunRepoRefusal(ctx, runId, ctx.deps.runRepo)) ??
    (await livenessRefusal(ctx, runId));

  return denied ?? { access, floorSchedule: start.name };
}

/** Lore-api has no record to bind the run to a repository by GitHub id, so it asks the floor which repository the run is of and never takes the request's `repoUrl` for it. */
async function floorRunRepoRefusal(
  ctx: StarterCheckContext,
  runId: string,
  runRepo: NonNullable<FloorGitCredentialDeps["runRepo"]>,
): Promise<FloorGitCredentialResult | null> {
  const run = await runRepo(runId);

  if (run === null) {
    return refuse403("run_not_active");
  }

  return run.repo?.replace(/^https:\/\//, "") === floorRepoOf(ctx.repo)
    ? null
    : refuse403("run_repo_mismatch");
}

async function runAndVisitRefusal(
  ctx: StarterCheckContext,
  runId: string,
  start: RecordedRunStart,
): Promise<FloorGitCredentialResult | null> {
  if (!sameRunRepo(ctx.record, start)) {
    return refuse403("run_repo_mismatch");
  }

  return livenessRefusal(ctx, runId);
}

async function livenessRefusal(
  ctx: StarterCheckContext,
  runId: string,
): Promise<FloorGitCredentialResult | null> {
  if (!(await isRunActive(ctx.deps, runId))) {
    return refuse403("run_not_active");
  }

  return (await isVisitActive(ctx.deps, ctx.body.visitId, runId))
    ? null
    : refuse403("visit_ended");
}

function sameRunRepo(
  record: RepoRecord | null,
  start: RecordedRunStart,
): boolean {
  return record?.githubId == null || start.githubRepoId === record.githubId;
}

export async function isRunActive(
  deps: FloorGitCredentialDeps,
  runId: string,
): Promise<boolean> {
  return deps.runOpen ? deps.runOpen(runId) : true;
}

async function isVisitActive(
  deps: FloorGitCredentialDeps,
  visitId: string,
  runId: string,
): Promise<boolean> {
  if (!deps.visitOpenFor) {
    return true;
  }

  return deps.visitOpenFor(visitId, runId);
}

async function checkStarterWrite(
  ctx: StarterCheckContext,
  runId: string,
  start: RecordedRunStart,
): Promise<FloorGitCredentialResult | Allowed> {
  if (await starterMayWrite(ctx.deps, ctx.repo, start)) {
    return { access: ctx.body.access };
  }

  if (eventAllowsReadBelowWrite(start, ctx.record)) {
    return { access: "read" };
  }
  await ctx.deps.cancelRun?.(runId);

  return refuse403("starter_below_write");
}

export const WRITE_LEVELS = new Set(["write", "maintain", "admin"]);

async function starterMayWrite(
  deps: FloorGitCredentialDeps,
  repo: string,
  start: RecordedRunStart,
): Promise<boolean> {
  if (start.startKind === "schedule") {
    return true;
  }

  return start.actorGithubId === null
    ? false
    : actorMayWrite(deps, repo, start.actorGithubId);
}

/** Lore's own App counts as write: GitHub answers `none` when asked for a bot's level as a collaborator. */
async function actorMayWrite(
  deps: FloorGitCredentialDeps,
  repo: string,
  actorGithubId: number,
): Promise<boolean> {
  if (await deps.isLoreApp?.(repo, actorGithubId)) {
    return true;
  }

  if (!deps.permissionOf) {
    return false;
  }

  return WRITE_LEVELS.has(await deps.permissionOf(repo, actorGithubId));
}

function eventAllowsReadBelowWrite(
  start: RecordedRunStart,
  record: RepoRecord | null,
): boolean {
  return start.startKind === "event" && reviewBelowWriteOn(record?.settings);
}
