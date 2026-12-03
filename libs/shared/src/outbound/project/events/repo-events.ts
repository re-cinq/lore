import type {
  RepoEvent,
  RepoEventsPage,
  RepoEventsPort,
} from "./repo-events-port.js";

/** The repository's bus events: what its Events tab lists, and the payload an ingest pod fetches by reference. */
export class RepoEvents {
  constructor(
    private readonly repo: string,
    private readonly events: RepoEventsPort,
  ) {}

  page(page: RepoEventsPage): Promise<RepoEvent[]> {
    return this.events.page(this.repo, page);
  }

  payload(id: string): Promise<unknown> {
    return this.events.payload(this.repo, id);
  }
}
