/** GitHub can stop delivering webhooks (a broken TLS chain for one) and only the events table shows it, so this reads when the last `github` event arrived. */
export interface WebhookActivityPort {
  /** The newest `github` event's capture time for `repo`, or null when it has none. */
  lastGithubEventAt(repo: string): Promise<Date | null>;
  /** The newest `github` event's capture time across every repo, or null when there is none. */
  lastGithubEventAnywhere(): Promise<Date | null>;
}
