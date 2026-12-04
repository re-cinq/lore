import {
  classifyWebhook,
  hookUrlProblem,
  type WebhookStatus,
} from "../../../domain/webhook-status.js";
import type { GitHubPort } from "../lib/github-port.js";

/** project.webhook: the repository's own hook on GitHub, judged against the URL Lore's events arrive at. */
export class RepoWebhook {
  constructor(
    private readonly repo: string,
    private readonly github: Pick<GitHubPort, "listHooks">,
  ) {}

  /** The hook's state; a URL GitHub cannot reach, or hooks GitHub will not list, answer `unknown` with the reason rather than failing the page. */
  async status(canonicalUrl: string): Promise<WebhookStatus> {
    const reason = hookUrlProblem(canonicalUrl);

    if (reason) {
      return { state: "unknown", canonicalUrl, reason };
    }

    try {
      return classifyWebhook(
        await this.github.listHooks(this.repo),
        canonicalUrl,
      );
    } catch (err) {
      return { state: "unknown", canonicalUrl, reason: readFailure(err) };
    }
  }
}

/** A 403 is the App lacking the Webhooks permission, which an admin can grant; anything else is a failed read. */
function readFailure(err: unknown): string {
  return (err as { status?: number }).status === 403
    ? "app_no_webhook_permission"
    : "read_failed";
}
