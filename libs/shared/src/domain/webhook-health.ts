// Flags a GitHub App whose webhooks have gone quiet while repositories are onboarded.
export const WEBHOOK_SILENCE_MS = 24 * 60 * 60 * 1000;

/** What the health check reads: how many repositories are onboarded, when GitHub last sent an event, and the current time. */
export interface WebhookHealthInput {
  onboardedRepos: number;
  lastGithubEventAt: Date | null;
  now: Date;
}

export function webhookHealthProblem(input: WebhookHealthInput): string | null {
  const { onboardedRepos, lastGithubEventAt, now } = input;

  if (onboardedRepos === 0) {
    return null;
  }

  if (
    lastGithubEventAt &&
    now.getTime() - lastGithubEventAt.getTime() <= WEBHOOK_SILENCE_MS
  ) {
    return null;
  }
  const lastArrival = lastGithubEventAt
    ? `the last arrived ${lastGithubEventAt.toISOString()}`
    : "none has arrived yet";
  const onboarded =
    onboardedRepos === 1
      ? "1 repository is onboarded"
      : `${onboardedRepos} repositories are onboarded`;

  return `no webhook from GitHub in the last 24 hours (${lastArrival}) while ${onboarded}: check the GitHub App's Recent deliveries`;
}
