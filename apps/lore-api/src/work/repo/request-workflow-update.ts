// A person with write on a repository asks for its Lore workflow pull request now instead of waiting for the hourly sweep (#4340). The request writes nothing to GitHub: it checks what the sweep checks before it takes a repository, records who asked, and puts one event on the bus, which the stations answer as the App.
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type {
  AuditLogEntry,
  AuditPort,
} from "@re-cinq/lore-shared/project/audit/audit-port.js";
import type { EventReporter } from "@re-cinq/lore-shared/project/events/event-reporter-port.js";
import type { GithubInstallationsRepository } from "@re-cinq/lore-shared/project/github-installations/github-installations-port.js";
import type { SettingsPort } from "@re-cinq/lore-shared/project/settings/settings-port.js";
import { enforceInstallationActive } from "./enforce-installation-active.js";
import { enforceNotAMirror } from "./enforce-not-a-mirror.js";

/** The event the stations answer by running the workflow update case for the one repository it names. */
export const WORKFLOW_UPDATE_REQUESTED = "repo.workflow_update.requested";

/** The `pipeline.audit_log` row of a request: GitHub shows the App as the pull request's author, so this row is what names the person. */
export const WORKFLOW_UPDATE_AUDIT = "workflow_update_requested";

/** The two writers of a taken request, bound to one database transaction. */
export interface WorkflowUpdateWrites {
  report: EventReporter;
  audit: Pick<AuditPort, "write">;
}

export interface WorkflowUpdateDeps {
  settings: Pick<SettingsPort, "mirrorOwner" | "isOnboarded">;
  installations: Pick<GithubInstallationsRepository, "findByAccount" | "list">;
  /** Runs `work` in one database transaction with the writers bound to it, committing when it resolves and rolling back when it rejects: the audit row and the event land together or not at all. */
  atomically(
    work: (writes: WorkflowUpdateWrites) => Promise<void>,
  ): Promise<void>;
  /** Whether the install has the repository moves switched on (`LORE_REPOSITORY_MOVES`): the stations hold no copy of that setting, so the event carries it. */
  movesOn: boolean;
  now: () => Date;
}

/** The person behind the request; null for a token caller, which has none. */
export type WorkflowUpdateAsker = { githubId: number; login: string } | null;

/** Refuses, with the reason and before anything is written, what the sweep would not take. Otherwise the audit row and the event are written in one transaction: no run is ever started that names nobody, and no request is recorded whose event never reached the bus. A write that fails fails the request, and nothing of it is kept. */
export async function requestWorkflowUpdate(
  deps: WorkflowUpdateDeps,
  repo: string,
  asker: WorkflowUpdateAsker,
): Promise<void> {
  await enforceUpdatable(deps, repo);
  const dedupeKey = workflowUpdateDedupeKey(repo, deps.now());

  await deps.atomically(async ({ audit, report }) => {
    await audit.write(auditRow(repo, asker, dedupeKey));
    await report.insert({
      eventName: WORKFLOW_UPDATE_REQUESTED,
      source: "internal",
      params: { repo, moves_on: deps.movesOn },
      dedupeKey,
    });
  });
}

/** What the sweep checks before it takes a repository: no mirror, an active App installation, and an onboarding pull request that has merged. */
async function enforceUpdatable(
  deps: Pick<WorkflowUpdateDeps, "settings" | "installations">,
  repo: string,
): Promise<void> {
  await enforceNotAMirror(deps.settings, repo);
  await enforceInstallationActive(deps.installations, repo);
  enforceTrue(
    await deps.settings.isOnboarded(repo),
    apiError(409),
    `${repo} is not onboarded: its onboarding pull request has not merged`,
  );
}

function auditRow(
  repo: string,
  asker: WorkflowUpdateAsker,
  dedupeKey: string,
): AuditLogEntry {
  return {
    event_type: WORKFLOW_UPDATE_AUDIT,
    repo,
    actor: asker ? `person:${asker.githubId}` : "token",
    payload: {
      event: WORKFLOW_UPDATE_REQUESTED,
      dedupe_key: dedupeKey,
      ...(asker ? { github_id: asker.githubId, login: asker.login } : {}),
    },
  };
}

/** One event per repository per minute: pressing twice runs once. A press in a later minute is a new event, which finds the pull request open or the files current and changes nothing. */
export function workflowUpdateDedupeKey(repo: string, at: Date): string {
  return `workflow-update:${repo.toLowerCase()}:${at.toISOString().slice(0, 16)}Z`;
}
