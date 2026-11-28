import type { WebhookActivityPort } from "./webhook-activity-port.js";

interface RecordedEvent {
  eventName: string;
  source: string;
  repo: string | null;
  capturedAt: Date;
}

/** In-memory WebhookActivityPort: the behavioral spec of both reads over the recorded events. */
export class InMemoryWebhookActivity implements WebhookActivityPort {
  private readonly events: RecordedEvent[] = [];

  record(event: RecordedEvent): void {
    this.events.push(event);
  }

  async lastGithubEventAt(repo: string): Promise<Date | null> {
    return newest(
      this.events.filter((e) => e.source === "github" && e.repo === repo),
    );
  }

  async lastGithubEventAnywhere(): Promise<Date | null> {
    return newest(this.events.filter((e) => e.source === "github"));
  }
}

function newest(events: RecordedEvent[]): Date | null {
  const times = events.map((e) => e.capturedAt.getTime());

  return times.length > 0 ? new Date(Math.max(...times)) : null;
}
