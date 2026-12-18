// Whose a backlog ticket's run is: the person who queued the ticket, so the floor checks their access to the repository as it does for any person's run.
import { PRIORITY_LABELS } from "../../domain/backlog/labels.js";
import { DISPATCH_LABELS } from "../../domain/task-types/dispatch-labels.js";
import type {
  IssueEvent,
  IssueRef,
} from "../../outbound/project/lib/github-port.js";
import { dispatchLabelOf } from "./label-dispatch.js";

export interface TicketOwnerInput {
  /** The issue's event history, oldest first. */
  events: readonly IssueEvent[];
  /** GitHub's id of whoever opened the issue, when known. */
  authorId?: number;
  /** The labels that put an issue in the backlog. */
  queueLabels: ReadonlySet<string>;
}

/** The newest person to add a label that queues the ticket, else its author; null when neither is known, which the floor reads as no one with write access. A bot's label is passed over: Lore's App adds the default priority after a person adds `lore`. */
export function ticketOwnerOf({
  events,
  authorId,
  queueLabels,
}: TicketOwnerInput): number | null {
  const queuedBy = events.findLast(
    (event) =>
      event.event === "labeled" &&
      event.label !== undefined &&
      queueLabels.has(event.label) &&
      event.actorId !== undefined &&
      !event.actorIsBot,
  );

  return queuedBy?.actorId ?? authorId ?? null;
}

/** The repository's dispatch label, the labels onboarding seeds and every priority label: any of them, added by a person, queues a ticket. */
export function queueLabelsOf(rawSettings: unknown): ReadonlySet<string> {
  return new Set([
    dispatchLabelOf(rawSettings),
    ...DISPATCH_LABELS.map(({ name }) => name),
    ...PRIORITY_LABELS,
  ]);
}

export interface TicketOwnerSources {
  events(): Promise<IssueEvent[]>;
  rawSettings(): Promise<unknown>;
}

/** Reads who queued the ticket. A rejection means GitHub could not answer: the caller starts nothing, and the next tick or event tries again. */
export async function readTicketOwner(
  sources: TicketOwnerSources,
  authorId: number | undefined,
): Promise<number | null> {
  const [events, rawSettings] = await Promise.all([
    sources.events(),
    sources.rawSettings(),
  ]);

  return ticketOwnerOf({
    events,
    authorId,
    queueLabels: queueLabelsOf(rawSettings),
  });
}

/** A repository as the upkeep holds it: its issues and its settings. */
export interface TicketOwnerProject {
  issues: { listEvents(number: number): Promise<IssueEvent[]> };
  settings: { rawSettings(): Promise<unknown> };
}

/** Who queued the issue, read from the repository the upkeep already holds. */
export function ownerOfIssue(
  { issues, settings }: TicketOwnerProject,
  issue: Pick<IssueRef, "number" | "authorId">,
): Promise<number | null> {
  return readTicketOwner(
    {
      events: () => issues.listEvents(issue.number),
      rawSettings: () => settings.rawSettings(),
    },
    issue.authorId,
  );
}
