import { enforceTrue } from "../../lib/enforce.js";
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
  askedWebhook,
  enrolFinishedEntry,
  enrolStartedEntry,
  unreachableCi,
  WEBHOOK_NOT_TRIED,
  type EnrolRun,
  type EnrolSteps,
  type WebhookAnswer,
} from "./enrol-run-record.js";
import {
  configureIngestCallbackSteps,
  logIngestConfigResult,
  type CallbackSteps,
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
  /** Asks lore-api to set the repository's webhook as the App; asked for a first onboarding only (#4341). */
  webhook?: () => Promise<WebhookAnswer>;
}

export interface EnrolTarget {
  /** The name the run was started on, which the repository's row holds: the audit rows and the ticket's attention section name the repository by it. */
  repo: string;
  /** The name GitHub gives the repository now, when the caller read it: the caller builds every GitHub call of the enrolment on it (#4341). */
  githubRepo?: string;
  /** The onboarding branch, which must already exist. */
  branch: string;
  taskId: string;
  /** The ticket to comment the gaps on, when the task has one. */
  issueNumber?: number;
  /** True for a first onboarding, as the request that queued it decided: the webhook is set here, and no pull request follows unless the repository's CI can reach Lore. */
  first?: boolean;
  /** The run and its starter, which the two enrolment audit rows name. */
  run?: EnrolRun;
}

export interface Enrolment {
  committed: string[];
  /** The "needs attention" markdown, or "" when enrolment left no gap. */
  attention: string;
  /** Why this run opens no pull request: a first onboarding whose CI could not reach Lore. */
  blocked?: string;
}

/** Throws, having changed nothing, when the row that names the run's starter cannot be written. Every attempt that got past that row writes the row of what was tried, also one that fails later: the failure is then still the one thrown. Throws at the end when that row cannot be written. */
export function enrolRepo(
  deps: EnrolRepoDeps,
  target: EnrolTarget,
): Promise<Enrolment> {
  return enrolPrepared(deps.audit, target, () => Promise.resolve(deps));
}

/** The same, for a caller whose dependencies can fail to be made (a credential that cannot be read, a repository with no client): the started row is written before `prepare` is asked, and an attempt that fails in it writes the finished row with nothing tried (#4341). */
export async function enrolPrepared(
  audit: AuditWriter,
  target: EnrolTarget,
  prepare: () => Promise<EnrolRepoDeps>,
): Promise<Enrolment> {
  await auditRun(audit, target, enrolStartedEntry);
  const progress: Progress = { steps: NOTHING_TRIED };
  const finished = () =>
    auditRun(audit, target, (run) => enrolFinishedEntry(run, progress.steps));

  try {
    const enrolment = await enrolled(await prepare(), target, progress);

    await finished();

    return enrolment;
  } catch (err) {
    return failedAfter(err, progress, finished);
  }
}

/** What the enrolment has tried so far, kept outside it so a throw does not lose it. */
interface Progress {
  steps: EnrolSteps;
  /** Set once the finished row was asked for, so a failure of that write is not answered by a second write. */
  recorded?: true;
}

const NOT_TRIED = { tried: false, succeeded: false };
const NOTHING_TRIED: EnrolSteps = {
  webhook: WEBHOOK_NOT_TRIED,
  ingestUrl: NOT_TRIED,
  ciAuth: NOT_TRIED,
  secret: NOT_TRIED,
  ciAuthMode: null,
};

async function enrolled(
  deps: EnrolRepoDeps,
  target: EnrolTarget,
  progress: Progress,
): Promise<Enrolment> {
  const { committed, steps, ...gaps } = await applyEnrolment(
    deps,
    target,
    progress,
  );
  const attention = await recordGaps(deps, target, gaps);

  await commentOnTicket(deps, target, attention);
  progress.recorded = true;

  return { committed, attention, ...blockOf(target, steps) };
}

/** The failure that stopped the enrolment is the one thrown; the finished row is written first, and a failure to write it does not replace the first one. */
async function failedAfter(
  err: unknown,
  progress: Progress,
  finished: () => Promise<void>,
): Promise<never> {
  if (!progress.recorded) {
    await finished().catch(() => undefined);
  }
  throw err;
}

type EntryOf = Parameters<typeof enrolStartedEntry>[0];

/** A caller that names no run (none in production) gets no row. */
async function auditRun(
  audit: AuditWriter,
  { repo, taskId, first, run }: EnrolTarget,
  entry: (enrolled: EntryOf) => Parameters<AuditWriter>[0],
): Promise<void> {
  if (run) {
    await audit(entry({ repo, taskId, first: first === true, run }));
  }
}

function blockOf(
  target: EnrolTarget,
  steps: CallbackSteps,
): { blocked?: string } {
  const blocked = target.first ? unreachableCi(target.repo, steps) : undefined;

  return blocked === undefined ? {} : { blocked };
}

async function applyEnrolment(
  deps: EnrolRepoDeps,
  target: EnrolTarget,
  progress: Progress,
) {
  await createDispatchLabels(deps.issues, target.repo);
  const { configFailures, workflowForm } = await settingsApplied(
    deps,
    target,
    progress,
  );
  const scaffold = await commitOnboardScaffold(
    deps.repo,
    target.branch,
    workflowForm,
  );

  await logTestInterfaceCheck(deps, target.branch).catch(() => undefined);

  return { ...scaffold, configFailures, steps: progress.steps };
}

/** The webhook's outcome, then the callback's, are put into `progress` as soon as each is known and before the scaffold work, so the finished row of an enrolment that fails later says what was really tried and set (#4341). */
async function settingsApplied(
  deps: EnrolRepoDeps,
  target: EnrolTarget,
  progress: Progress,
) {
  const webhook = await webhookOf(deps, target);

  progress.steps = { ...NOTHING_TRIED, webhook: webhook.step };
  enforceTrue(!webhook.routeMissing, Error, ROUTE_NOT_SERVED);
  const callback = await configureCallback(deps, target.repo);

  progress.steps = { ...callback.steps, webhook: webhook.step };

  return {
    configFailures: [...webhook.failures, ...callback.configFailures],
    workflowForm: callback.workflowForm,
  };
}

/** A webhook lore-api could not set is a gap a person reads (FR-707). A route lore-api does not serve is not: the pod asked is of an earlier build, so the station fails before it writes anything else and the line's retry asks again (#4341). */
const ROUTE_NOT_SERVED =
  "lore-api does not serve the onboarding webhook route (lore-api answered 404): an upgrade of Lore is in progress, and this enrolment has to run again";

/** An Update setup's request set the webhook already, with the administrator's token. */
async function webhookOf(deps: EnrolRepoDeps, target: EnrolTarget) {
  if (!target.first || !deps.webhook) {
    return { step: WEBHOOK_NOT_TRIED, failures: [], routeMissing: false };
  }
  const { step, failure, routeMissing } = await askedWebhook(deps.webhook);

  return {
    step,
    failures: failure === null ? [] : [failure],
    routeMissing,
  };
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
): Promise<{
  configFailures: string[];
  workflowForm: WorkflowForm;
  steps: CallbackSteps;
}> {
  let workflowForm: WorkflowForm = "existing";
  const { failures, steps } = await configureIngestCallbackSteps(
    deps.settings,
    async () => {
      const key = await deps.ciKey();

      workflowForm = workflowFormOf(key);

      return key;
    },
  );

  logIngestConfigResult(repo, failures);

  return { configFailures: failures, workflowForm, steps };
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
  {
    failures,
    configFailures,
  }: Pick<OnboardAttention, "failures" | "configFailures">,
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
