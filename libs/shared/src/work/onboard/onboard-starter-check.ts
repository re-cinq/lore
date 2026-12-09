// The check every service station of the onboard line makes before it writes to GitHub as the App (#4341): the person's permission was checked when the request was served, and the App writes later, in a run.

import { errorMessage } from "../../lib/error-classify.js";
import type { RunStartRow } from "../../outbound/floor/run-starts.js";

export type RecordedStart = Pick<
  RunStartRow,
  "startKind" | "actorGithubId" | "githubRepoId"
>;

/** What the check reads, each at the moment the station runs. */
export interface OnboardStarterDeps {
  /** How the run started, from `lore.run_starts`; null when nothing recorded it. */
  runStart(runId: string): Promise<RecordedStart | null>;
  /** The numeric id and current full name GitHub gives for the name, read as the App. */
  githubRepo(repo: string): Promise<{ id: number; fullName: string }>;
  /** Why the App's installation cannot act on the repository, or null when it is active and holds it. */
  installationProblem(repo: string): Promise<string | null>;
  /** GitHub's permission, as the App, for the user with this numeric id. */
  permissionOf(repo: string, userId: number): Promise<string>;
}

export interface OnboardRun {
  repo: string;
  runId: string;
}

/** `startedBy` is `person:<GitHub id>`, `event:<GitHub id>` or `schedule`, as the audit rows name the starter. `githubRepo` is the full name GitHub gives the repository now: the name every GitHub call of the station is made on, so that no write depends on the redirect from a name the repository had before (#4341). */
export type OnboardStarterCheck =
  | { ok: true; startedBy: string; githubRepoId: number; githubRepo: string }
  | { ok: false; reason: string };

const WRITE_LEVELS = new Set(["write", "maintain", "admin"]);

/** Refuses unless the name still resolves to the repository the onboarding was queued for, the installation is active and holds it, and the starter still has write. A run with no person (`schedule`) passes the third check unasked. */
export async function checkOnboardStarter(
  deps: OnboardStarterDeps,
  run: OnboardRun,
): Promise<OnboardStarterCheck> {
  try {
    return await checked(deps, run);
  } catch (err) {
    return refused(
      `the starter's access to ${run.repo} could not be checked: ${errorMessage(err)}`,
    );
  }
}

async function checked(
  deps: OnboardStarterDeps,
  run: OnboardRun,
): Promise<OnboardStarterCheck> {
  const start = await deps.runStart(run.runId);

  if (!start) {
    return refused(
      `no start is recorded for run ${run.runId}, so nobody answers for it`,
    );
  }
  const onGithub = await deps.githubRepo(run.repo);

  if (onGithub.id !== start.githubRepoId) {
    return refused(
      `${run.repo} now names GitHub repository ${onGithub.id}, and this onboarding was queued for repository ${start.githubRepoId}`,
    );
  }

  return accessChecked(deps, { ...run, githubRepo: onGithub.fullName }, start);
}

/** The run with the name GitHub gives its repository now; the reasons name the repository as the run does. */
type ResolvedRun = OnboardRun & { githubRepo: string };

/** The repository is told by its GitHub id alone (#4341), checked above. The installation and the starter's permission are read on the name GitHub gives it now. */
async function accessChecked(
  deps: OnboardStarterDeps,
  run: ResolvedRun,
  start: RecordedStart,
): Promise<OnboardStarterCheck> {
  const reason =
    (await deps.installationProblem(run.githubRepo)) ??
    (await starterProblem(deps, run, start));

  return reason === null
    ? {
        ok: true,
        startedBy: startedByOf(start),
        githubRepoId: start.githubRepoId,
        githubRepo: run.githubRepo,
      }
    : refused(reason);
}

function refused(reason: string): OnboardStarterCheck {
  return { ok: false, reason };
}

async function starterProblem(
  deps: OnboardStarterDeps,
  run: ResolvedRun,
  start: RecordedStart,
): Promise<string | null> {
  if (start.startKind === "schedule") {
    return null;
  }

  if (start.actorGithubId === null) {
    return `run ${run.runId} names no person whose access to ${run.repo} can be read`;
  }
  const level = await deps.permissionOf(run.githubRepo, start.actorGithubId);

  return WRITE_LEVELS.has(level)
    ? null
    : `the person who started this onboarding (GitHub id ${start.actorGithubId}) no longer has write on ${run.repo}: GitHub answers ${level}`;
}

function startedByOf(start: RecordedStart): string {
  return start.startKind === "schedule"
    ? "schedule"
    : `${start.startKind}:${start.actorGithubId}`;
}
