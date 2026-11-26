// The reconciliation job (specs/machine-callers-own-credentials FR-241): every onboarded repository through lore-api's reconcile route, one at a time. The sweep keeps no state, so a failed step is asked again on the next run (FR-251) and a moved repository costs lore-api one row read (FR-243).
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
}

export async function reconcileRepos(
  deps: ReconcileReposDeps,
): Promise<string> {
  const tally: Record<RepoOutcome, string[]> = {
    moved: [],
    pending: [],
    failed: [],
  };

  for (const repo of await deps.repos()) {
    const answer = await askFor(deps.reconcile, repo);

    if (answer.status === 503) {
      return MOVES_OFF;
    }
    tally[judge(repo, answer, deps.log)].push(repo);
  }

  return `repository moves: ${counted(tally, "moved")}, ${counted(tally, "pending")}, ${counted(tally, "failed")}`;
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
