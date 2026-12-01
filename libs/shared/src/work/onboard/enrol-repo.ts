// Enrolling a repository: its dispatch labels, the ingest callback, and the verbatim scaffolding on the onboarding branch. Everything that could not be done is audited and handed back as the "needs attention" section, so the caller decides where a person reads it.

import { decideTestInterfaceCheck } from "../../domain/test-command-manifest.js";
import {
  anyWorkflowsPermissionFailure,
  onboardAttentionSection,
  type OnboardAttention,
} from "./onboard-attention.js";
import {
  auditOnboardFailuresIfAny,
  createDispatchLabels,
  type AuditWriter,
  type LabelIssues,
} from "./onboard-audit.js";
import {
  configureIngestCallback,
  logIngestConfigResult,
  type CiKey,
  type CiKeySource,
  type IngestCallbackSettings,
} from "./onboard-ingest-callback.js";
import {
  commitOnboardScaffold,
  type ScaffoldRepo,
  type WorkflowForm,
} from "./onboard-scaffold.js";

export interface EnrolRepoDeps {
  repo: ScaffoldRepo;
  settings: IngestCallbackSettings & {
    rawSettings?(): Promise<Record<string, unknown> | null>;
  };
  /** The repository's own CI key, written as its LORE_INGEST_TOKEN secret. */
  ciKey: CiKeySource;
  issues: LabelIssues;
  audit: AuditWriter;
}

export interface EnrolTarget {
  repo: string;
  /** The onboarding branch, which must already exist. */
  branch: string;
  taskId: string;
  /** The ticket to comment the gaps on, when the task has one. */
  issueNumber?: number;
}

export interface Enrolment {
  committed: string[];
  /** The "needs attention" markdown, or "" when enrolment left no gap. */
  attention: string;
}

export async function enrolRepo(
  deps: EnrolRepoDeps,
  target: EnrolTarget,
): Promise<Enrolment> {
  const scaffold = await applyEnrolment(deps, target);
  const attention = await recordGaps(
    deps,
    target,
    scaffold.failures,
    scaffold.configFailures,
  );

  await commentOnTicket(deps, target, attention);

  return { committed: scaffold.committed, attention };
}

async function applyEnrolment(deps: EnrolRepoDeps, target: EnrolTarget) {
  await createDispatchLabels(deps.issues, target.repo);
  const callback = await configureCallback(deps, target.repo);
  const scaffold = await commitOnboardScaffold(
    deps.repo,
    target.branch,
    callback.workflowForm,
  );

  await logTestInterfaceCheck(deps, target.branch).catch(() => undefined);

  return { ...scaffold, configFailures: callback.configFailures };
}

/** Reports a repo whose test interface (manifest in a file or in settings, plus the lore-tests workflow) is already in place; nothing is scaffolded either way. */
async function logTestInterfaceCheck(
  deps: EnrolRepoDeps,
  branch: string,
): Promise<void> {
  const manifestFile = await deps.repo.read(".lore/test-commands.yml", branch);
  const workflowFile = await deps.repo.read(
    ".github/workflows/lore-tests.yml",
    branch,
  );
  const settings = await deps.settings.rawSettings?.();
  const check = decideTestInterfaceCheck({
    manifestFileDeclared: manifestFile !== null,
    workflowFileDeclared: workflowFile !== null,
    settingsTestCommands: settings?.test_commands,
  });

  if (check.status === "configured") {
    console.log("test interface: configured");
  }
}

async function configureCallback(
  deps: EnrolRepoDeps,
  repo: string,
): Promise<{ configFailures: string[]; workflowForm: WorkflowForm }> {
  let workflowForm: WorkflowForm = "existing";
  const configFailures = await configureIngestCallback(
    deps.settings,
    async () => {
      const key = await deps.ciKey();

      workflowForm = workflowFormOf(key);

      return key;
    },
  );

  logIngestConfigResult(repo, configFailures);

  return { configFailures, workflowForm };
}

function workflowFormOf(key: CiKey): WorkflowForm {
  if (key.workflowMoved === undefined) {
    return "existing";
  }

  return key.workflowMoved ? "moved" : "two-mode";
}

async function recordGaps(
  deps: EnrolRepoDeps,
  target: EnrolTarget,
  failures: OnboardAttention["failures"],
  configFailures: string[],
): Promise<string> {
  const gaps: OnboardAttention = {
    failures,
    configFailures,
    workflowsPermissionDenied: anyWorkflowsPermissionFailure(failures),
  };

  await auditOnboardFailuresIfAny(
    { taskId: target.taskId, targetRepo: target.repo, ...gaps },
    deps.audit,
  );

  return onboardAttentionSection(gaps);
}

async function commentOnTicket(
  deps: EnrolRepoDeps,
  target: EnrolTarget,
  attention: string,
): Promise<void> {
  if (attention !== "" && target.issueNumber !== undefined) {
    await deps.issues.comment?.(target.issueNumber, attention);
  }
}
