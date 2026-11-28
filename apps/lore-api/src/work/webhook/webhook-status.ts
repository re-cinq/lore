import { githubCanReach } from "@re-cinq/lore-shared/github-reachable-url.js";

/** Classifies repo's GitHub webhooks against the canonical hook URL (`LORE_WEBHOOK_URL`, the public `/api/events` URL the ingress rewrites onto lore-api's `POST /api/webhook/github`); no IO (route lists hooks + calls this). */

export const REQUIRED_EVENTS = [
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "issue_comment",
  "issues",
  "repository",
  /** A branch push: a protected branch's base moving under its pull requests, and the Utopia commit mirror's walk of the default branch. */
  "push",
  /** A release published or edited, and a tag created: the Utopia release mirror pushes the repo's tags and releases again. */
  "release",
  "create",
  /** A finished build on a pull request's head: the implementation loop's upkeep fixes a loop pull request whose CI went red after its run settled, and judges a parked wait at once (specs/external-floor FR12.19). */
  "check_suite",
] as const;

export interface RepoHook {
  id: number;
  active: boolean;
  events: string[];
  config: { url?: string };
  last_response?: { code: number | null; status: string | null };
}

export type WebhookState =
  | "configured"
  | "wrong_url"
  | "inactive"
  | "narrow_events"
  | "delivery_failing"
  | "missing"
  | "unknown";

export interface WebhookStatus {
  state: WebhookState;
  canonicalUrl: string;
  hookId?: number;
  url?: string | null;
  events?: string[];
  active?: boolean;
  lastCode?: number | null;
  reason?: string;
}

export type HookUrlProblem =
  "webhook_host_not_configured" | "webhook_host_not_public";

export function hookUrlProblem(url: string): HookUrlProblem | null {
  if (!url) {
    return "webhook_host_not_configured";
  }

  return githubCanReach(url) ? null : "webhook_host_not_public";
}

export function classifyWebhook(
  hooks: RepoHook[],
  canonicalUrl: string,
): WebhookStatus {
  const reason = hookUrlProblem(canonicalUrl);

  if (reason) {
    return { state: "unknown", canonicalUrl, reason };
  }

  const lore = findLoreHook(hooks, canonicalUrl);

  if (!lore) {
    return { state: "missing", canonicalUrl };
  }

  const base = baseStatus(canonicalUrl, lore);

  return { state: deriveHookState(lore, base), ...base };
}

/** Prefer the hook whose url is an exact canonical match, else any hook at a Lore hook path. */
function findLoreHook(
  hooks: RepoHook[],
  canonicalUrl: string,
): RepoHook | undefined {
  return (
    hooks.find((h) => h.config.url === canonicalUrl) ?? hooks.find(isLoreHook)
  );
}

function baseStatus(
  canonicalUrl: string,
  lore: RepoHook,
): Omit<WebhookStatus, "state"> {
  return {
    canonicalUrl,
    hookId: lore.id,
    url: lore.config.url ?? null,
    events: lore.events,
    active: lore.active,
    lastCode: lore.last_response?.code ?? null,
  };
}

const HOOK_STATE_RULES: Array<{
  state: WebhookState;
  failing: (lore: RepoHook, base: Omit<WebhookStatus, "state">) => boolean;
}> = [
  {
    state: "wrong_url",
    failing: (_lore, base) => base.url !== base.canonicalUrl,
  },
  { state: "inactive", failing: (lore) => !lore.active },
  {
    state: "narrow_events",
    failing: (lore) => !eventsCovered(lore.events),
  },
  {
    state: "delivery_failing",
    failing: (_lore, base) => isFailingDelivery(base.lastCode ?? null),
  },
];

function deriveHookState(
  lore: RepoHook,
  base: Omit<WebhookStatus, "state">,
): WebhookState {
  return (
    HOOK_STATE_RULES.find((rule) => rule.failing(lore, base))?.state ??
    "configured"
  );
}

/** Does this hook's event list cover everything the bus dispatches? */
function eventsCovered(events: string[]): boolean {
  return (
    events.includes("*") || REQUIRED_EVENTS.every((e) => events.includes(e))
  );
}

function isFailingDelivery(lastCode: number | null): boolean {
  return lastCode !== null && lastCode >= 400;
}

/** Every path Lore has pointed a repo hook at: the public front door (rewritten onto lore-api by the ingress) and the pre-ADR-044 Floor ingress. A hook at either is ours — the classifier reports the legacy one as `wrong_url` and ensure repoints it in place instead of creating a second hook, so the legacy path stays listed for as long as any repo may still carry it. Host-agnostic on purpose: the host is what a repoint changes. */
export const LORE_HOOK_PATHS = ["/api/events", "/api/webhook/github"] as const;

export function isLoreHook(hook: { config: { url?: string } }): boolean {
  const url = hook.config.url ?? "";

  return LORE_HOOK_PATHS.some((path) => url.endsWith(path));
}
