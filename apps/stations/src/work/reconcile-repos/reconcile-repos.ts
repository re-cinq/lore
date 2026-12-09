// The reconciliation job (specs/machine-callers-own-credentials FR-241): every onboarded repository through lore-api's reconcile route, one at a time. The sweep keeps no state, so a failed step is asked again on the next run (FR-251) and a moved repository costs lore-api one row read (FR-243). The workflow update case (#4340) runs for every repository whether the moves are on or off: lore-api's 503 ends the credential steps of the pass, not the pass.
import { writeBudget, type WriteBudget } from "./pass-order.js";
import {
  askFor,
  counted,
  refusedLine,
  type RepoAnswer,
} from "../lib/repo-sweep.js";

export interface ReconcileReposDeps {
  repos: () => Promise<string[]>;
  reconcile: (repo: string) => Promise<RepoAnswer>;
  log: (line: string) => void;
  /** Settles the repository's workflow pull request: true while no workflow of it has to move (FR-249). Absent: no workflow step. */
  workflow?: (repo: string, pass: WorkflowPass) => Promise<boolean>;
  /** Deletes the repository's LORE_INGEST_TOKEN secret where the shared token's withdrawal left it opening nothing (FR-486); asked only once lore-api answers the token withdrawn (FR-531). Absent: no deletion. */
  dropSecret?: (repo: string) => Promise<void>;
}

/** What the workflow step is told about the pass it runs in. */
export interface WorkflowPass {
  /** False once lore-api answered that the repository moves are off: the step then moves nothing and records nothing about a move. */
  movesOn: boolean;
  /** Asked before the repository's first write (branch, commits, pull request): false when the pass has written for as many repositories as it may, and the write waits for a later pass. */
  claimWrite: () => boolean;
}

export const MOVES_OFF =
  "repository moves are off: lore-api answered the reconcile 503 (LORE_REPOSITORY_MOVES is not true)";

type RepoOutcome = "moved" | "pending" | "failed";

const WEBHOOK = new Set(["moved", "pending", "failed"]);
const CI_AUTH = new Set(["kept", "set", "failed"]);

interface Reconciled {
  webhook: string;
  ci_auth: string;
  errors: string[];
  /** Absent from a lore-api older than FR-531, which is read as not withdrawn. */
  shared_token_withdrawn?: boolean;
}

/** What a pass gathers on its way through the repositories. */
interface Pass {
  movesOn: boolean;
  tally: Record<RepoOutcome, string[]>;
  undeleted: string[];
  budget: WriteBudget;
  /** Repositories whose workflow update failed while the moves are off, where no tally names them. */
  unUpdated: string[];
}

export async function reconcileRepos(
  deps: ReconcileReposDeps,
): Promise<string> {
  const pass: Pass = {
    movesOn: true,
    tally: { moved: [], pending: [], failed: [] },
    undeleted: [],
    budget: writeBudget(),
    unUpdated: [],
  };

  for (const repo of await deps.repos()) {
    await visit(repo, deps, pass);
  }

  return `${movesLine(pass)}${updatesNote(pass)}`;
}

/** One repository's turn. lore-api is asked until it answers once that the moves are off (FR-242); from then on the pass asks it nothing and runs the workflow update case alone. */
async function visit(
  repo: string,
  deps: ReconcileReposDeps,
  pass: Pass,
): Promise<void> {
  const answer = pass.movesOn ? await askFor(deps.reconcile, repo) : null;

  if (answer === null || movesOff(answer)) {
    pass.movesOn = false;
    await updateOnly(repo, deps, pass);

    return;
  }
  const { tally, undeleted } = pass;
  const outcome = await judgeWithWorkflow(repo, answer, deps, pass);

  tally[outcome].push(repo);
  undeleted.push(...(await undeletedOf(repo, answer, deps)));
}

/** lore-api's answer that the install has the moves switched off; any other 503 (a proxy, a restart) is that repository's failure and tells nothing about the switch. */
function movesOff(answer: { status: number; body: string }): boolean {
  return answer.status === 503 && answer.body.includes("repository_moves_off");
}

/** The workflow update case with the moves off: no credential step, and one repository's failure is logged and named without stopping the others. */
async function updateOnly(
  repo: string,
  deps: ReconcileReposDeps,
  pass: Pass,
): Promise<void> {
  try {
    await deps.workflow?.(repo, workflowPass(repo, pass));
  } catch (error) {
    deps.log(`${repo}: workflow pull request failed: ${String(error)}`);
    pass.unUpdated.push(repo);
  }
}

function workflowPass(repo: string, pass: Pass): WorkflowPass {
  const { budget } = pass;

  return { movesOn: pass.movesOn, claimWrite: () => budget.claim(repo) };
}

function movesLine(pass: Pass): string {
  const { tally } = pass;

  return pass.movesOn
    ? `repository moves: ${counted(tally, "moved")}, ${counted(tally, "pending")}, ${counted(tally, "failed")}${undeletedNote(pass.undeleted)}`
    : MOVES_OFF;
}

/** What the update case did, said only where the line before it does not: the repositories the pass's limit left for the next pass, and, with the moves off, where no tally names a repository, the ones it wrote for and the ones that failed. */
function updatesNote(pass: Pass): string {
  const { budget } = pass;
  const parts = [
    named(pass.movesOn ? [] : budget.written, "written"),
    named(budget.deferred, "left for the next pass"),
    named(pass.unUpdated, "failed"),
  ].filter((part) => part !== "");

  return parts.length === 0 ? "" : `; workflow updates: ${parts.join(", ")}`;
}

function named(repos: string[], what: string): string {
  return repos.length === 0
    ? ""
    : `${repos.length} ${what} (${repos.join(", ")})`;
}

/** The repository, when its leftover secret was to be deleted and was not. */
async function undeletedOf(
  repo: string,
  answer: RepoAnswer,
  deps: ReconcileReposDeps,
): Promise<string[]> {
  return !withdrawn(answer) || (await secretDropped(repo, deps)) ? [] : [repo];
}

function withdrawn(answer: RepoAnswer): boolean {
  return (
    answer.status === 200 && parse(answer.body)?.shared_token_withdrawn === true
  );
}

/** FR-487: a deletion that fails is logged and named in the summary, and changes neither the repository's move outcome nor the sweep. */
async function secretDropped(
  repo: string,
  deps: ReconcileReposDeps,
): Promise<boolean> {
  try {
    await deps.dropSecret?.(repo);

    return true;
  } catch (error) {
    deps.log(`${repo}: LORE_INGEST_TOKEN not deleted: ${String(error)}`);

    return false;
  }
}

function undeletedNote(repos: string[]): string {
  return repos.length === 0
    ? ""
    : `; LORE_INGEST_TOKEN not deleted: ${repos.join(", ")}`;
}

async function judgeWithWorkflow(
  repo: string,
  answer: RepoAnswer,
  deps: ReconcileReposDeps,
  pass: Pass,
): Promise<RepoOutcome> {
  const outcome = judge(repo, answer, deps.log);

  if (!deps.workflow || outcome === "failed") {
    return outcome;
  }

  try {
    const merged = await deps.workflow(repo, workflowPass(repo, pass));

    return outcome === "moved" && merged ? "moved" : "pending";
  } catch (error) {
    deps.log(`${repo}: workflow pull request failed: ${String(error)}`);

    return "failed";
  }
}

function judge(
  repo: string,
  answer: RepoAnswer,
  log: ReconcileReposDeps["log"],
): RepoOutcome {
  if (answer.status !== 200) {
    log(refusedLine(repo, answer));

    return "failed";
  }
  const doc = parse(answer.body);

  if (!doc) {
    log(`${repo}: 200 with an unreadable answer: ${answer.body.slice(0, 300)}`);

    return "failed";
  }

  return judgeSteps(repo, doc, log);
}

function judgeSteps(
  repo: string,
  doc: Reconciled,
  log: ReconcileReposDeps["log"],
): RepoOutcome {
  if (doc.webhook === "failed" || doc.ci_auth === "failed") {
    log(`${repo}: ${doc.errors.join("; ") || "a step failed"}`);

    return "failed";
  }

  return doc.webhook === "moved" ? "moved" : "pending";
}

function parse(body: string): Reconciled | null {
  try {
    const doc = JSON.parse(body) as Partial<Reconciled>;

    return WEBHOOK.has(String(doc.webhook)) &&
      CI_AUTH.has(String(doc.ci_auth)) &&
      Array.isArray(doc.errors)
      ? (doc as Reconciled)
      : null;
  } catch {
    return null;
  }
}
