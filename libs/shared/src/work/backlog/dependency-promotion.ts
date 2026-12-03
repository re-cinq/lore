import type { IssueRef } from "../../outbound/project/lib/github-port.js";
import { orderBacklog } from "../../domain/backlog/select-next-issue.js";
import { candidateHoldOf, type TicketGuardDeps } from "./ticket-guards.js";

/** What taking a dependency in a waiting ticket's place needs from the tick. */
export interface PromotionPorts {
  deps: TicketGuardDeps;
  admits(issueNumber: number): boolean;
  start(ticket: IssueRef): Promise<void>;
  /** Tickets already looked at, so a cycle of dependencies is walked once. */
  visited: Set<number>;
}

export interface Waiting {
  waiting: number;
  waitsOn: number[];
}

/** Starts the first open dependency that is itself a queued ticket no guard holds, going down through the dependencies it waits on; `visited` keeps a cycle from being walked twice. */
export async function startFirstDependency(
  repo: string,
  { waiting, waitsOn }: Waiting,
  ports: PromotionPorts,
): Promise<boolean> {
  for (const number of waitsOn.filter((n) => !ports.visited.has(n))) {
    ports.visited.add(number);
    const dependency = await queuedDependency(repo, waiting, number, ports);

    if (dependency && (await startUnguarded(repo, dependency, ports))) {
      return true;
    }
  }

  return false;
}

async function startUnguarded(
  repo: string,
  dependency: IssueRef,
  ports: PromotionPorts,
): Promise<boolean> {
  const { guard, waitsOn } = await candidateHoldOf(
    repo,
    dependency,
    ports.deps,
  );

  if (guard === "open_blocker") {
    return startFirstDependency(repo, waitingOf(dependency, waitsOn), ports);
  }

  if (guard !== null) {
    return false;
  }
  await ports.start(dependency);

  return true;
}

function waitingOf(ticket: IssueRef, waitsOn: number[]): Waiting {
  return { waiting: ticket.number, waitsOn };
}

/** The open dependency when the loop could work it: a ticket with a priority label that the cap admits. A dependency outside the backlog is said so, since nothing else will ever start it. */
async function queuedDependency(
  repo: string,
  waiting: number,
  number: number,
  ports: PromotionPorts,
): Promise<IssueRef | null> {
  const { deps } = ports;
  const dependency = await deps.getIssue(repo, number).catch(() => null);

  if (dependency?.state !== "open") {
    return null;
  }

  if (orderBacklog([dependency]).length === 0) {
    console.log(
      `[implementation-loop] ${repo}: skipped #${waiting} — waits on #${number} (outside the backlog: no priority label)`,
    );

    return null;
  }

  return ports.admits(number) ? dependency : null;
}
