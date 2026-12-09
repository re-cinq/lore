// The workflow update case for one repository (#4340): what a pass of reconcile-repos runs for each onboarded repository, and what a request for a single repository runs outside a pass. It writes nothing to the repository but the branch, its commits and the pull request: no variable, no secret, no webhook.
import { getPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  IN_FLIGHT_TASK_STATUSES,
  ONBOARD_IN_FLIGHT_TASK_SQL,
  ONBOARD_REPO_STATE_SQL,
  toOnboardState,
  type OnboardRepoRow,
  type OnboardTaskRow,
} from "@re-cinq/lore-shared";
import { loreOwnLogin } from "@re-cinq/lore-shared/project/github-installations/lore-own-login.js";
import { projectFor } from "../../outbound/project-boot.js";
import { clearStepError, setStepError } from "./step-error.js";
import { withWorkflowLock, type WorkflowLockSession } from "./workflow-lock.js";
import { moving, type WorkflowContext } from "./workflow-plan.js";
import { settleWorkflowPr } from "./workflow-pr.js";

/** What the step is told about the run it belongs to. */
export interface WorkflowStepPass {
  /** Whether the install has the repository moves switched on (`LORE_REPOSITORY_MOVES`). Off, nothing is moved and no `workflow_moved` is recorded or taken back. */
  movesOn: boolean;
  /** Asked before the repository's first write; false leaves the write to a later pass. Absent, as for a request for one repository, the write counts towards no pass's limit. */
  claimWrite?: () => boolean;
}

/** `settled`: the step ran. `waiting`: an onboarding or re-onboarding is in flight, and the step gave way, before reading the repository or, for one that started while it read, before writing to it; or a pull request is open on the branch while Lore's own login is unknown, and the step waits for it as it waits for its own. Nothing is written and no error is recorded. `locked`: another run holds the repository's lock, and it is left to that one. */
export type WorkflowStepState = "settled" | "waiting" | "locked";

export interface WorkflowStep {
  state: WorkflowStepState;
  /** The repository's `workflow_moved` as the step leaves it (FR-249): true while none of its workflows reads the ingest secret where that has to move. */
  moved: boolean;
}

/** The step failed, and the failure is on the repository's row: `lore.repos.last_error` holds it under `workflow: `, so nothing more is owed to it and the job's next pass tries the repository again. A failure that is NOT on the row (the lock, the first reads, a moved repository's read of FR-249e, the record itself) is never answered as this: it is thrown. */
export interface WorkflowStepFailure {
  state: "failed";
  error: unknown;
}

export type WorkflowStepOutcome = WorkflowStep | WorkflowStepFailure;

/** What the step reads of the repository's row. */
export interface WorkflowRow {
  workflowMoved: boolean;
  mode: string | null;
}

/** The workflow update case for one repository as the job's pass runs it: every failure is thrown, recorded on the repository's row or not, and fails the repository in that pass. */
export async function updateRepoWorkflows(
  repo: string,
  pass: WorkflowStepPass,
): Promise<WorkflowStep> {
  const outcome = await runWorkflowStep(repo, pass);

  if (outcome.state === "failed") {
    throw outcome.error;
  }

  return outcome;
}

/** Runs the workflow update case for one repository, holding its lock from before the first read to after the last write. The caller has checked that the repository is onboarded (its onboarding pull request merged), is no mirror and has an active installation. A failure the step has kept in `lore.repos.last_error` under `workflow: ` is answered as `failed`, and the next success clears it; every other failure is thrown, so a caller can tell what is finished from what has to be tried again. */
export async function runWorkflowStep(
  repo: string,
  pass: WorkflowStepPass,
): Promise<WorkflowStepOutcome> {
  const locked = await withWorkflowLock(getPool(), repo, (session) =>
    underLock(repo, pass, session),
  );

  return locked.held
    ? locked.value
    : { state: "locked", moved: (await workflowRow(repo)).workflowMoved };
}

/** The repository's row. A repository with no row (deleted or renamed since it was listed, or since its update was requested) is a failure and throws: nothing is assumed about it. */
export async function workflowRow(repo: string): Promise<WorkflowRow> {
  const { rows } = await getPool().query<{
    workflow_moved: boolean | null;
    ci_auth_mode: string | null;
  }>(
    "SELECT workflow_moved, ci_auth_mode FROM lore.repos WHERE full_name = $1",
    [repo],
  );

  const [row] = rows;

  enforceTrue(row, Error, `${repo} has no row in lore.repos`);

  return {
    workflowMoved: row.workflow_moved === true,
    mode: row.ci_auth_mode ?? null,
  };
}

async function underLock(
  repo: string,
  pass: WorkflowStepPass,
  session: WorkflowLockSession,
): Promise<WorkflowStepOutcome> {
  const row = await workflowRow(repo);
  const onboarding = await onboardingOf(repo);
  const waiting = { state: "waiting", moved: row.workflowMoved } as const;

  if (onboarding.inFlight) {
    return waiting;
  }
  const gate = onboardingGate(repo, onboarding.pull, session);
  const result = await settled(repo, row, { ...pass, ...onboarding, gate });

  if (typeof result !== "boolean") {
    return result;
  }

  return gate.gaveWay ? waiting : { state: "settled", moved: result };
}

/** Whether the step gave way, at its second look for an onboarding or to an open pull request it cannot tell to be Lore's, and the look itself. */
interface Gate {
  gaveWay: boolean;
  ask(): Promise<boolean>;
  wait(): void;
}

function onboardingGate(
  repo: string,
  pull: string | null,
  session: WorkflowLockSession,
): Gate {
  const gate: Gate = {
    gaveWay: false,
    ask: async () => {
      gate.gaveWay = await startedSince(repo, pull, session);

      return gate.gaveWay;
    },
    wait: () => {
      gate.gaveWay = true;
    },
  };

  return gate;
}

/** The give-way check again, serialized with onboarding (FR-680): asked immediately before the step's first write to GitHub. The step try-takes the key an onboarding submission holds while it reads the onboarding state and writes its task, and keeps it until its last write. With the key held, no submission is between its read and its commit, so the state read here is the latest, and a submission that arrives now waits for the step to end. True when a submission holds the key, when an onboarding is in flight now, or when the repository's onboarding pull request is another one than the step first read. */
async function startedSince(
  repo: string,
  pull: string | null,
  session: WorkflowLockSession,
): Promise<boolean> {
  if (!(await session.holdOnboarding())) {
    return true;
  }
  const now = await onboardingOf(repo);

  return now.inFlight || now.pull !== pull;
}

/** The sweep gives way to Update setup: an onboarding or re-onboarding task in flight, or an onboarding pull request not yet merged, and the step reads nothing. The pull request of a re-onboarding whose run has ended is only known by its URL, which the step checks before it opens anything. */
async function onboardingOf(
  repo: string,
): Promise<{ inFlight: boolean; pull: string | null }> {
  const pool = getPool();
  const { rows: repos } = await pool.query<OnboardRepoRow>(
    ONBOARD_REPO_STATE_SQL,
    [repo],
  );
  const { rows: tasks } = await pool.query<OnboardTaskRow>(
    ONBOARD_IN_FLIGHT_TASK_SQL,
    [repo, [...IN_FLIGHT_TASK_STATUSES]],
  );
  const state = toOnboardState(repos[0], tasks[0]);

  return {
    inFlight: Boolean(state.inFlightTaskId ?? state.openOnboardingPrUrl),
    pull: repos[0]?.onboarding_pr_url ?? null,
  };
}

type Settling = WorkflowStepPass & { pull: string | null; gate: Gate };

/** FR-249e: a row recorded as moved loses the record only once a workflow is known to read the secret, and a failure before the default branch was read is not written to its `last_error`, so a read that failed leaves a moved repository as it was: that failure is thrown. Any other failure is recorded and answered as `failed`; when the record itself cannot be written, the failure it was recording is thrown. */
async function settled(
  repo: string,
  row: WorkflowRow,
  pass: Settling,
): Promise<boolean | WorkflowStepFailure> {
  const context = { mode: row.mode, movesOn: pass.movesOn };
  const recorded = moving(context) && row.workflowMoved;
  const known = { change: !recorded, deferred: false };

  try {
    const moved = await settledPr(repo, { context, recorded, known, pass });

    const record = { context, row, moved, known };

    await (pass.gate.gaveWay ? undefined : recordSettled(repo, record));

    return moving(context) ? moved : row.workflowMoved;
  } catch (error) {
    return recordedFailure(repo, error, known);
  }
}

async function recordedFailure(
  repo: string,
  error: unknown,
  known: Known,
): Promise<WorkflowStepFailure> {
  if (!known.change) {
    throw error;
  }
  await setStepError(repo, "workflow", error).catch(() => {
    throw error;
  });

  return { state: "failed", error };
}

/** What the step learns on its way: that the default branch needs a change, and that the pass had no write left for it. */
interface Known {
  change: boolean;
  deferred: boolean;
}

interface Settle {
  context: WorkflowContext;
  recorded: boolean;
  known: Known;
  pass: Settling;
}

async function settledPr(repo: string, settle: Settle): Promise<boolean> {
  const { repo: files, pulls } = await projectFor(repo);
  const { known, pass } = settle;
  const deps = {
    repo: files,
    pulls,
    context: settle.context,
    appLogin: loreOwnLogin,
    ...giveWayHooks(pass),
    claimWrite: () => claimed(pass, known),
    onChange: () => {
      known.change = true;
    },
  };

  return settleWorkflowPr(
    deps,
    settle.recorded ? () => takeBackWorkflowMoved(repo, known) : undefined,
  );
}

/** What makes the step give way: the onboarding pull request it first read, its second look for an onboarding, and the wait for an open pull request it cannot tell to be Lore's. */
function giveWayHooks(pass: Settling) {
  return {
    onboardingPull: pass.pull,
    giveWay: pass.gate.ask,
    onWait: pass.gate.wait,
  };
}

/** A write the pass refused is no success: the repository's recorded error, if it has one, stays until its write has gone through. */
function claimed(pass: Settling, known: Known): boolean {
  const allowed = pass.claimWrite?.() ?? true;

  known.deferred = !allowed;

  return allowed;
}

/** `workflow_moved` is the record of the move (FR-249), so it is written only on the move: a token-mode repository's update never records it, and neither does any update while the moves are off. */
async function recordSettled(
  repo: string,
  settle: {
    context: WorkflowContext;
    row: WorkflowRow;
    moved: boolean;
    known: Known;
  },
): Promise<void> {
  if (moving(settle.context) && settle.moved && !settle.row.workflowMoved) {
    await getPool().query(
      "UPDATE lore.repos SET workflow_moved = true WHERE full_name = $1",
      [repo],
    );
  }

  if (!settle.known.deferred) {
    await clearStepError(repo, "workflow");
  }
}

async function takeBackWorkflowMoved(
  repo: string,
  known: Known,
): Promise<void> {
  await getPool().query(
    "UPDATE lore.repos SET workflow_moved = false WHERE full_name = $1",
    [repo],
  );
  known.change = true;
}
