// Counts the human actions the factory needed for a story (lore_human_interventions_total), each read from one GitHub event; a `[bot]` login never counts.
import type { EventHandler } from "@re-cinq/lore-shared/project/events/drain-loop.js";
import { recordHumanIntervention } from "@re-cinq/lore-shared/otel/metrics.js";

export const HUMAN_INTERVENTION_EVENTS: readonly string[] = [
  "github.pull_request.closed",
  "github.push",
  "github.issues.unlabeled",
  "github.issues.edited",
];

type Params = Record<string, unknown>;

/** Pure: the counter is the only effect, so no database or floor is needed. */
export function humanInterventionHandlers(): Map<string, EventHandler> {
  const wrap =
    (count: (params: Params) => void): EventHandler =>
    (params) => {
      if (typeof params.repo === "string" && params.repo !== "") {
        count(params);
      }

      return Promise.resolve();
    };

  return new Map<string, EventHandler>([
    ["github.pull_request.closed", wrap(prClosed)],
    ["github.push", wrap(push)],
    ["github.issues.unlabeled", wrap(unlabeled)],
    ["github.issues.edited", wrap(edited)],
  ]);
}

function prClosed(params: Params): void {
  if (
    params.merged === false &&
    isLoopBranch(params.branch) &&
    isPerson(params.sender_login)
  ) {
    recordHumanIntervention(String(params.repo), "pr_closed_unmerged");
  }
}

const AGENT_COMMIT_AUTHOR = "Lore Agent";

function push(params: Params): void {
  if (!isLoopBranch(params.branch) || !Array.isArray(params.commit_authors)) {
    return;
  }

  for (const author of params.commit_authors as unknown[]) {
    if (isPerson(author) && author !== AGENT_COMMIT_AUTHOR) {
      recordHumanIntervention(String(params.repo), "human_commit");
    }
  }
}

const BLOCKED_LABEL = "lore:blocked";

function unlabeled(params: Params): void {
  if (params.label === BLOCKED_LABEL && isPerson(params.sender_login)) {
    recordHumanIntervention(String(params.repo), "park_answered");
  }
}

const PRIORITY_PREFIX = "priority:";

function edited(params: Params): void {
  const issue = params.issue as { labels?: unknown } | undefined;
  const labels: unknown[] = Array.isArray(issue?.labels) ? issue.labels : [];
  const prioritised = labels.some(
    (l) => typeof l === "string" && l.startsWith(PRIORITY_PREFIX),
  );

  if (prioritised && isPerson(params.sender_login)) {
    recordHumanIntervention(String(params.repo), "ticket_edited");
  }
}

const LOOP_BRANCH_PREFIX = "lore/implementation-loop/";

function isLoopBranch(branch: unknown): boolean {
  return typeof branch === "string" && branch.startsWith(LOOP_BRANCH_PREFIX);
}

function isPerson(login: unknown): boolean {
  return typeof login === "string" && login !== "" && !login.endsWith("[bot]");
}
