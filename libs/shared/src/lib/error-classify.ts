// Runtime array (not just a type): NodeResultSchema's zod enum drops any class not listed here.
export const FAILURE_CATEGORIES = [
  "anthropic-credit",
  "anthropic-rate-limit",
  "github-workflows-permission",
  "github-permission",
  "auth",
  "agent-settings-missing",
  "repo-checkout",
  "infra",
  "unclaimed",
  "unknown",
] as const;

export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];

export interface StepFailure {
  step: string;
  error: string;
}

export interface ClassifiedFailure extends StepFailure {
  category: FailureCategory;
  hint: string;
}

const HINTS: Record<FailureCategory, string> = {
  "anthropic-credit":
    "The model vendor's account is out of money: top up the Anthropic account behind ANTHROPIC_API_KEY, pay or re-enable the GCP billing account behind Vertex, or top up / raise the OpenAI billing limit.",
  "anthropic-rate-limit":
    "Anthropic rate limit hit — retry later or raise the account's rate limits.",
  "github-workflows-permission":
    "Grant the Lore GitHub App the 'Workflows: Read & write' permission and accept the install update on the target org.",
  "github-permission":
    "Check the Lore GitHub App's repository permissions and that it is installed on the target repo.",
  auth: "Authentication failed — the token or credential is invalid or expired.",
  "agent-settings-missing":
    "The AgentDefinition's skills_source is unreachable, so the init never wrote /agent/.claude/settings.json and Claude Code hard-errored. Verify skills_source on the recipe points at a reachable skills registry (see #1125) — every Claude-agent node on the affected cluster fails identically until it does.",
  "repo-checkout":
    "The pod could not clone the repository, so the agent never started. GitHub answers 'Repository not found' when it refuses the run's token for that repo. If an earlier node of this run cloned it, the token was used before GitHub finished issuing it and re-running is right; if every node fails here, the Lore GitHub App has lost access to the repo (renamed, transferred, or removed from the installation).",
  infra:
    "The pod died rather than the work failing — a crash, an OOM, an eviction, a preemption, or a Job deadline. Re-running is the right response; check pod events if it repeats.",
  unclaimed:
    "No cluster-agent claimed the run, so nothing ever ran. The clusters offering these tags are named above: check the registry (Clusters page) for one that is paused, offline, or absent. Re-running cannot help until one is active and un-paused.",
  unknown:
    "Unrecognized failure — see the Event Timeline metadata and agent pod logs.",
};

/** GitHub's "resource not accessible by integration" is either a workflow-file permission gap or a general one, depending on which step failed. */
function resourceNotAccessibleCategory(
  message: string,
  step?: string,
): FailureCategory | undefined {
  if (!/resource not accessible by integration/i.test(message)) {
    return undefined;
  }

  return step && /\.github\/workflows\//i.test(step)
    ? "github-workflows-permission"
    : "github-permission";
}

// Ordered most-specific-first — e.g. settings-file runs ahead of `infra`, whose CR also carries BackoffLimitExceeded.
const CATEGORY_MATCHERS: ((
  message: string,
  step?: string,
) => FailureCategory | undefined)[] = [
  // Matches every vendor's out-of-money phrasing: Anthropic's credit balance, Gemini's spent quota, a Vertex project's unpaid or disabled billing account, and OpenAI's quota and billing limits. Several are 403s or 429s, so this runs before the auth and rate-limit matchers.
  (m) =>
    /credit balance is too low|insufficient credits?|exceeded your current quota|insufficient_quota|prepayment credits are depleted|issues with your billing account|outstanding balance|billing_disabled|billing_hard_limit_reached|billing hard limit|billing_not_active|account is not active, please check your billing/i.test(
      m,
    )
      ? "anthropic-credit"
      : undefined,
  (m) => (/rate.?limit|\b429\b/i.test(m) ? "anthropic-rate-limit" : undefined),
  // GitHub's 422 on a workflow-file write; the message names the file, so no step context is needed.
  (m) =>
    /refusing to allow .* workflow/i.test(m)
      ? "github-workflows-permission"
      : undefined,
  resourceNotAccessibleCategory,
  // The App's installation-token mint for a repository it cannot reach — a renamed or removed repo; no retry reaches it (#2006).
  (m) =>
    /not accessible to the parent installation/i.test(m)
      ? "github-permission"
      : undefined,
  (m) => (/\b403\b|forbidden/i.test(m) ? "github-permission" : undefined),
  (m) => (/\b401\b|bad credentials|unauthorized/i.test(m) ? "auth" : undefined),
  (m) =>
    /settings file not found/i.test(m) ? "agent-settings-missing" : undefined,
  // git's own words for a clone the host refused; anchored to git's phrasing so an agent merely discussing a missing repo is not read as a dead checkout.
  (m) =>
    /remote: repository not found|fatal: repository '[^']*' not found/i.test(m)
      ? "repo-checkout"
      : undefined,
  // Anchored to Kubernetes phrasings so a bare "timed out" from the Anthropic API isn't misreported as a pod death.
  (m) =>
    /backofflimitexceeded|createcontainerconfigerror|deadlineexceeded|oomkilled|evicted|\bpreempt(?:ed|ing)\b|job .* timed out|timed out waiting/i.test(
      m,
    )
      ? "infra"
      : undefined,
];

export function classifyError(
  message: string,
  step?: string,
): { category: FailureCategory; hint: string } {
  const category = categorize(message, step);

  return { category, hint: HINTS[category] };
}

function categorize(message: string, step?: string): FailureCategory {
  for (const matcher of CATEGORY_MATCHERS) {
    const category = matcher(message, step);

    if (category) {
      return category;
    }
  }

  return "unknown";
}

const CATEGORY_LABELS: Record<FailureCategory, string> = {
  "anthropic-credit": "Anthropic credit balance too low",
  "anthropic-rate-limit": "Anthropic rate limit hit",
  "github-workflows-permission": "GitHub App missing Workflows permission",
  "github-permission": "GitHub App permission denied",
  auth: "Authentication failed",
  "agent-settings-missing":
    "Agent settings file missing (skills_source unreachable)",
  "repo-checkout": "Repository clone refused",
  infra: "Pod or Job infrastructure failure",
  unclaimed: "No cluster-agent claimed the run",
  unknown: "Unknown error",
};

// Categories no retry can clear (credential/permission/balance); `unclaimed` included since re-running the previous node can't summon a cluster (#1648). `anthropic-rate-limit`/`infra`/`unknown` deliberately excluded — retry can succeed there.
const PERMANENT: ReadonlySet<FailureCategory> = new Set<FailureCategory>([
  "anthropic-credit",
  "unclaimed",
  "auth",
  "github-permission",
  "github-workflows-permission",
  "agent-settings-missing",
]);

export function failureHint(category: FailureCategory): string {
  return HINTS[category];
}

// `hasOwn`, not `in`: `in` walks the prototype chain, so "toString"/"constructor" would falsely pass.
export function isFailureCategory(value: string): value is FailureCategory {
  return Object.hasOwn(HINTS, value);
}

export function isPermanentFailure(category: FailureCategory): boolean {
  return PERMANENT.has(category);
}

export function summarizeFailures(failures: StepFailure[]): {
  summary: string;
  details: ClassifiedFailure[];
} {
  const details: ClassifiedFailure[] = failures.map((f) => {
    const { category, hint } = classifyError(f.error, f.step);

    return { ...f, category, hint };
  });

  const counts = new Map<FailureCategory, number>();

  for (const d of details) {
    counts.set(d.category, (counts.get(d.category) ?? 0) + 1);
  }

  const summary = [...counts.entries()]
    .map(
      ([category, count]) =>
        `${CATEGORY_LABELS[category]} (${count} file${count === 1 ? "" : "s"})`,
    )
    .join("; ");

  return { summary, details };
}

export class TaskFailure extends Error {
  readonly details: ClassifiedFailure[];

  constructor(summary: string, details: ClassifiedFailure[]) {
    super(summary);
    this.name = "TaskFailure";
    this.details = details;
  }
}

// Use in `catch (e)` blocks (where `e` is `unknown`) instead of typing the binding `any`.
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
