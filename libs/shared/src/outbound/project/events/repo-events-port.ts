import { EVENT_COLUMNS, type Event } from "../../../domain/models/event.js";
import { pickColumns } from "../../../lib/row.js";

/** The columns the repository's Events tab shows of an event. */
export const REPO_EVENT_COLUMNS = pickColumns(EVENT_COLUMNS, [
  "id",
  "eventName",
  "source",
  "params",
  "capturedAt",
] as const);

/** One event as the Events tab lists it: what was captured, and the stations drain's delivery of it, `undelivered` when the drain never received it. */
export type RepoEvent = Pick<
  Event,
  "id" | "eventName" | "source" | "params" | "capturedAt"
> & { status: string };

export interface RepoEventsPage {
  limit: number;
  offset: number;
}

/** `pipeline.events` read one repository at a time. */
export interface RepoEventsPort {
  /** The repository's events, newest first; of two captured in the same instant, the one recorded later first. */
  page(repo: string, page: RepoEventsPage): Promise<RepoEvent[]>;
  /** The payload stored with one of the repository's events, whatever JSON it is; null for another repository's event, an absent one, an id that names no event, or one that carries none. */
  payload(repo: string, id: string): Promise<unknown>;
}
