import type {
  RepoEvent,
  RepoEventsPage,
  RepoEventsPort,
} from "./repo-events-port.js";

/** An event as a test records it: whose it is, when it was captured, and what it carries. */
export interface SeededEvent {
  repo: string | null;
  eventName: string;
  capturedAt: Date;
  payload?: unknown;
  status?: string;
}

interface StoredEvent extends SeededEvent {
  id: string;
}

/** In-memory RepoEventsPort: the behavioural spec the Postgres adapter is held to. */
export class InMemoryRepoEvents implements RepoEventsPort {
  private readonly events: StoredEvent[] = [];

  /** Captures one event and answers its id. */
  record(event: SeededEvent): string {
    const id = String(this.events.length + 1);

    this.events.push({ ...event, id });

    return id;
  }

  async page(repo: string, { limit, offset }: RepoEventsPage) {
    return this.events
      .filter((event) => event.repo === repo)
      .toSorted(
        (left, right) =>
          right.capturedAt.getTime() - left.capturedAt.getTime() ||
          Number(right.id) - Number(left.id),
      )
      .slice(offset, offset + limit)
      .map(listed);
  }

  async payload(repo: string, id: string): Promise<unknown> {
    const event = this.events.find(
      (stored) => stored.id === id && stored.repo === repo,
    );

    return event?.payload ?? null;
  }
}

function listed(event: StoredEvent): RepoEvent {
  return {
    id: event.id,
    eventName: event.eventName,
    source: "internal",
    params: event.payload === undefined ? {} : { payload: event.payload },
    capturedAt: event.capturedAt,
    status: event.status ?? "undelivered",
  };
}
