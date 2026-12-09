import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
// Enrols the repository the onboard run was started on: its labels, the ingest callback and the verbatim scaffolding on the run's branch. What could not be done is produced as `attention`, which the pull request then carries.

import {
  defineStation,
  type Handle,
  type Report,
  type RunningStation,
  type Tools,
} from "@re-cinq/floor-station";
import { parseGitRef } from "@re-cinq/lore-shared/floor/floor-items.js";
import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";
import {
  enrolPrepared,
  type EnrolRepoDeps,
  type EnrolTarget,
  type Enrolment,
} from "@re-cinq/lore-shared/onboard/enrol-repo.js";
import { octokitOptions } from "@re-cinq/lore-shared/project/lib/platform-github-auth.js";
import { commitFile } from "@re-cinq/lore-shared/project/lib/platform-github-repo-content.js";
import type { ScaffoldRepo } from "@re-cinq/lore-shared/onboard/onboard-scaffold.js";
import type { AuditWriter } from "@re-cinq/lore-shared/onboard/onboard-audit.js";
import { Octokit } from "octokit";
import type { Project } from "@re-cinq/lore-shared";
import { projectFor } from "../../outbound/project-boot.js";
import { mintRepoCiKey } from "../../outbound/repo-ci-key.js";
import { pipeline } from "../../outbound/queues.js";
import {
  starterCheck,
  targetRepoOf,
  type StarterCheck,
} from "../starter-check.js";
import { askOnboardingWebhook } from "./onboarding-webhook.js";

export interface EnrolDeps {
  /** Made before anything is written: the station fails with its reason (#4341). */
  check: StarterCheck;
  /** `credential` reads the token the run carries, which the commits are then made with; it answers none when the run carries none, and the App commits. It is read inside the enrolment, after the started audit row. */
  enrol(target: EnrolTarget, credential: CarriedCredential): Promise<Enrolment>;
}

type CarriedCredential = () => Promise<string | undefined>;

export interface EnrolWiring {
  audit: AuditWriter;
  /** Builds what the enrolment writes through; a repository with no client fails here. */
  prepare(target: EnrolTarget, credential?: string): Promise<EnrolRepoDeps>;
}

/** The enrolment with its audit rows around the preparation too: the started row is written right after the starter check, before the credential is read and the clients are built, so an attempt that fails there still leaves both rows (#4341). */
export function enrolThrough(wiring: EnrolWiring): EnrolDeps["enrol"] {
  return (target, credential) =>
    enrolPrepared(wiring.audit, target, async () =>
      wiring.prepare(target, await credential()),
    );
}

const productionDeps: EnrolDeps = {
  check: starterCheck,
  enrol: enrolThrough({
    audit: (entry) => pipeline().audit.write(entry),
    prepare: enrolDepsOf,
  }),
};

/** Every GitHub call is made on the name the starter check read from GitHub for the repository's id (`githubRepo`); the row, the CI key and the audit rows stay on the name the run was started on (#4341). */
async function enrolDepsOf(
  target: EnrolTarget,
  credential?: string,
): Promise<EnrolRepoDeps> {
  const githubRepo = target.githubRepo ?? target.repo;
  const onGithub = await projectFor(githubRepo);
  const stored =
    githubRepo === target.repo ? onGithub : await projectFor(target.repo);

  return {
    repo: credential
      ? committingAs(onGithub.repo, credential, githubRepo)
      : onGithub.repo,
    settings: settingsOf(onGithub, stored),
    ciKey: () => mintRepoCiKey(target.repo),
    issues: onGithub.issues,
    audit: (entry) => pipeline().audit.write(entry),
    webhook: () => askOnboardingWebhook(target.repo, undefined, githubRepo),
  };
}

/** The variables and the secret are written on GitHub's name; the row's settings are read under the stored one. */
function settingsOf(
  onGithub: Project,
  stored: Project,
): EnrolRepoDeps["settings"] {
  return {
    setRepoVariable: (name, value) =>
      onGithub.settings.setRepoVariable(name, value),
    setRepoSecret: (name, value) =>
      onGithub.settings.setRepoSecret(name, value),
    rawSettings: () => stored.settings.rawSettings(),
  };
}

function committingAs(
  repo: ScaffoldRepo,
  credential: string,
  repoName: string,
): ScaffoldRepo {
  const ok = new Octokit({
    ...octokitOptions(process.env),
    auth: credential,
  });

  return {
    read: (path, ref) => repo.read(path, ref),
    defaultBranch: () => repo.defaultBranch(),
    commitFile: (branch, path, content, message) =>
      commitFile(ok, repoName, branch, { path, content, message }),
  };
}

export function enrolHandle(deps: EnrolDeps): Handle {
  return async ({ needs, runId }, tools) => {
    try {
      const verdict = await deps.check({ repo: targetRepoOf(needs), runId });

      return verdict.ok
        ? await enrolled(deps, tools, {
            needs,
            target: targetOf(needs, verdict.githubRepo),
            run: runOf(runId, verdict),
          })
        : { outcome: "failed", error: verdict.reason };
    } catch (err) {
      return { outcome: "failed", error: errorMessage(err) };
    }
  };
}

/** `repo` is the name the run was started on; `githubRepo` the one the check read from GitHub. */
function targetOf(
  needs: Record<string, string>,
  githubRepo: string,
): EnrolTarget {
  return {
    ...parseGitRef(needs.target),
    githubRepo,
    taskId: needs.task_id,
    ...ticketOf(needs),
  };
}

function runOf(
  runId: string,
  passed: { startedBy: string; githubRepoId: number },
): CheckedVisit["run"] {
  return {
    runId,
    startedBy: passed.startedBy,
    githubRepoId: passed.githubRepoId,
  };
}

interface CheckedVisit {
  needs: Record<string, string>;
  target: EnrolTarget;
  run: { runId: string; startedBy: string; githubRepoId: number };
}

/** A first onboarding whose CI could not reach Lore fails here, so the line opens no pull request for it. */
async function enrolled(
  deps: EnrolDeps,
  tools: Tools,
  { needs, target, run }: CheckedVisit,
): Promise<Report> {
  const { attention, blocked } = await deps.enrol(
    { ...target, first: firstOnboardingOf(needs), run },
    () => carriedCredential(needs, tools),
  );

  return blocked === undefined
    ? { outcome: "success", produced: { attention } }
    : { outcome: "failed", error: blocked };
}

/** What the request decided under its lock and the run carries as `first_onboarding` (#4341): the row's `onboarding_pr_merged` is not read again here, because the "onboarded" route and merge-check can change it while the run waits. Only the item `false` makes an Update setup. A run that carries no item (one a pod of the previous build started during a rollout) or an unreadable one is taken as a first onboarding: that is the reading under which a person with write alone may have started it, so the webhook is set with the repository's own secret, CI that cannot reach Lore stops the run before a pull request, and the audit rows say so. Taking it as an Update setup would skip the webhook and that stop for a repository that may never have had either. */
function firstOnboardingOf(needs: Partial<Record<string, string>>): boolean {
  return needs.first_onboarding !== "false";
}

function ticketOf(needs: Record<string, string>): { issueNumber?: number } {
  const named = needs.issue_number;

  return typeof named === "string" &&
    /^[1-9]\d*$/.test(named) &&
    Number.isSafeInteger(Number(named))
    ? { issueNumber: Number(named) }
    : {};
}

/** A declared credential that is blank is an error: falling back to the App would defeat FR-296. */
async function carriedCredential(
  needs: Record<string, string>,
  tools: Tools,
): Promise<string | undefined> {
  if (!("credential" in needs)) {
    return undefined;
  }

  const credential = (await tools.read("credential")).toString("utf8").trim();

  enforceTrue(credential, Error, "the run's credential is blank");

  return credential;
}

export function startEnrolStation(): RunningStation {
  return defineStation("onboard-enrol", enrolHandle(productionDeps));
}
