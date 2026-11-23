// Enrolling a repository: its dispatch labels, the ingest callback, and the verbatim scaffolding on the onboarding branch. Everything that could not be done is audited and handed back as the "needs attention" section, so the caller decides where a person reads it.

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
  type CiKeySource,
  type IngestCallbackSettings,
} from "./onboard-ingest-callback.js";
import {
  commitOnboardScaffold,
  type ScaffoldRepo,
} from "./onboard-scaffold.js";

export interface EnrolRepoDeps {
  repo: ScaffoldRepo;
  settings: IngestCallbackSettings;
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
  await createDispatchLabels(deps.issues, target.repo);
  const configFailures = await configureCallback(deps, target.repo);
  const { committed, failures } = await commitOnboardScaffold(
    deps.repo,
    target.branch,
  );
  const gaps = {
    failures,
    configFailures,
    workflowsPermissionDenied: anyWorkflowsPermissionFailure(failures),
  };

  await auditGaps(deps, target, gaps);

  return { committed, attention: onboardAttentionSection(gaps) };
}

async function configureCallback(
  deps: EnrolRepoDeps,
  repo: string,
): Promise<string[]> {
  const configFailures = await configureIngestCallback(
    deps.settings,
    deps.ciKey,
  );

  logIngestConfigResult(repo, configFailures);

  return configFailures;
}

function auditGaps(
  deps: EnrolRepoDeps,
  target: EnrolTarget,
  gaps: OnboardAttention,
): Promise<void> {
  return auditOnboardFailuresIfAny(
    { taskId: target.taskId, targetRepo: target.repo, ...gaps },
    deps.audit,
  );
}
