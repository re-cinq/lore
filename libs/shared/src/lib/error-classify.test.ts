import { describe, it, expect } from "vitest";
import {
  classifyError,
  failureHint,
  isFailureCategory,
  isPermanentFailure,
  summarizeFailures,
  TaskFailure,
} from "./error-classify.js";

describe("classifyError", () => {
  it("returns anthropic-credit for a credit-balance message", () => {
    expect(
      classifyError(
        '400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}',
      ),
    ).toMatchObject({ category: "anthropic-credit" });
  });

  it("returns anthropic-credit for Gemini's exceeded your current quota message", () => {
    expect(
      classifyError(
        "429 You exceeded your current quota, please check your plan and billing details.",
      ),
    ).toMatchObject({
      category: "anthropic-credit",
    });
  });

  it("returns anthropic-credit for Gemini's insufficient_quota message", () => {
    expect(classifyError("429 insufficient_quota")).toMatchObject({
      category: "anthropic-credit",
    });
  });

  it("returns anthropic-credit for Gemini's depleted prepayment credits message", () => {
    expect(
      classifyError(
        "429 Your prepayment credits are depleted. Please go to AI Studio to manage your project and billing.",
      ),
    ).toMatchObject({
      category: "anthropic-credit",
    });
  });

  it("returns anthropic-credit for Vertex's unpaid billing account 403", () => {
    expect(
      classifyError(
        '[API Error: {"error":{"message":"{\\n  \\"error\\": {\\n    \\"code\\": 403,\\n    \\"message\\": \\"There are issues with your billing account, please resolve / pay your outstanding balance for project: projects/647955581268\\",\\n    \\"status\\": \\"PERMISSION_DENIED\\"\\n  }\\n}\\n","code":403,"status":"Forbidden"',
      ),
    ).toMatchObject({ category: "anthropic-credit" });
  });

  it("returns anthropic-credit for a GCP project whose billing is disabled", () => {
    expect(
      classifyError(
        "403 This API method requires billing to be enabled. reason: BILLING_DISABLED",
      ),
    ).toMatchObject({ category: "anthropic-credit" });
  });

  it("returns anthropic-credit for OpenAI's billing hard limit", () => {
    expect(
      classifyError(
        '400 {"error":{"message":"Billing hard limit has been reached","type":"invalid_request_error","code":"billing_hard_limit_reached"}}',
      ),
    ).toMatchObject({ category: "anthropic-credit" });
  });

  it("returns anthropic-credit for OpenAI's inactive billing account", () => {
    expect(
      classifyError(
        '429 {"error":{"message":"Your account is not active, please check your billing details on our website.","type":"billing_not_active","code":"billing_not_active"}}',
      ),
    ).toMatchObject({ category: "anthropic-credit" });
  });

  it("returns anthropic-rate-limit for a 429 rate limit message", () => {
    expect(classifyError("429 rate limit exceeded")).toMatchObject({
      category: "anthropic-rate-limit",
    });
  });

  it("returns anthropic-rate-limit for a plain 429 too many requests message", () => {
    expect(classifyError("429 Too Many Requests")).toMatchObject({
      category: "anthropic-rate-limit",
    });
  });

  it("returns github-permission for resource-not-accessible without a workflow path", () => {
    expect(
      classifyError("Resource not accessible by integration"),
    ).toMatchObject({ category: "github-permission" });
  });

  it("returns github-permission for an installation token refused for a repository the App cannot reach", () => {
    expect(
      classifyError(
        "There is at least one repository that does not exist or is not accessible to the parent installation.",
      ),
    ).toMatchObject({ category: "github-permission" });
  });

  it("returns github-permission for a bare 403", () => {
    expect(classifyError("403 Forbidden")).toMatchObject({
      category: "github-permission",
    });
  });

  it("returns auth for a 401 bad credentials message", () => {
    expect(classifyError("401 Bad credentials")).toMatchObject({
      category: "auth",
    });
  });

  it("returns anthropic-credit for an insufficient-credit message", () => {
    expect(classifyError("insufficient credit for this request")).toMatchObject(
      {
        category: "anthropic-credit",
      },
    );
  });

  it("returns anthropic-credit for the agent's bare terminal text", () => {
    expect(classifyError("Credit balance is too low")).toMatchObject({
      category: "anthropic-credit",
    });
  });

  it("returns infra for a Job-level BackoffLimitExceeded", () => {
    expect(
      classifyError(
        "BackoffLimitExceeded: Job has reached the specified backoff limit",
      ),
    ).toMatchObject({ category: "infra" });
  });

  it("returns non-permanent infra for CreateContainerConfigError", () => {
    const message =
      'CreateContainerConfigError: secret "agent-token" not found';

    expect(classifyError(message)).toMatchObject({ category: "infra" });
    expect(isPermanentFailure(classifyError(message).category)).toBe(false);
  });

  it("returns infra for a Job deadline and for an evicted pod", () => {
    expect(
      classifyError(
        "DeadlineExceeded: Job was active longer than the deadline",
      ),
    ).toMatchObject({ category: "infra" });
    expect(classifyError("Pod was Evicted: ephemeral storage")).toMatchObject({
      category: "infra",
    });
  });

  it("returns repo-checkout for git refusing the run's clone of the repository", () => {
    expect(
      classifyError(
        "init container \"init\" exited 128: remote: Repository not found. fatal: repository 'https://github.com/re-cinq/Otto.git/' not found",
      ),
    ).toMatchObject({ category: "repo-checkout" });
  });

  it("does not count repo-checkout as permanent, since a clone refused once can succeed on the next attempt", () => {
    expect(isPermanentFailure("repo-checkout")).toBe(false);
  });

  it("returns infra for a pod the cluster preempted", () => {
    expect(
      classifyError(
        "pod stopped by Kubernetes (Preempting): Preempted in order to admit critical pod",
      ),
    ).toMatchObject({ category: "infra" });
  });

  it("returns unknown for an unrecognized message", () => {
    expect(classifyError("something exploded")).toMatchObject({
      category: "unknown",
    });
  });

  it("returns agent-settings-missing for a missing Claude settings file", () => {
    expect(
      classifyError(
        "Error: Settings file not found: /agent/.claude/settings.json",
      ),
    ).toMatchObject({ category: "agent-settings-missing" });
  });

  it("classifies the missing-settings message ahead of the generic infra fallback, since the same CR also carries a BackoffLimitExceeded failureReason", () => {
    expect(
      classifyError(
        "Error: Settings file not found: /agent/.claude/settings.json",
      ).category,
    ).not.toBe("infra");
  });

  it("includes a non-empty remediation hint for every category", () => {
    const messages = [
      "credit balance is too low",
      "429 rate limit",
      "Resource not accessible by integration",
      "401 Bad credentials",
      "BackoffLimitExceeded: Job has reached the specified backoff limit",
      "Settings file not found: /agent/.claude/settings.json",
      "weird unmatched failure",
    ];

    for (const m of messages) {
      expect(classifyError(m).hint.length).toBeGreaterThan(0);
    }
  });
});

describe("the infra matcher and the agent's own timeouts", () => {
  it.each([
    "DeadlineExceeded: Job was active longer than specified deadline",
    "Job lore-station-x timed out",
    "timed out waiting for the condition",
    "OOMKilled",
    "Evicted: The node was low on resource: ephemeral-storage",
  ])("classifies %s as infra", (message) => {
    expect(classifyError(message)).toMatchObject({ category: "infra" });
  });

  it("leaves the agent's own request timeout unclassified, not infra, since the infra hint wrongly implies the pod died", () => {
    expect(classifyError("Request timed out")).toMatchObject({
      category: "unknown",
    });
  });
});

describe("isFailureCategory", () => {
  it("accepts a category the module declares", () => {
    expect(isFailureCategory("anthropic-credit")).toBe(true);
  });

  it("rejects a name inherited from Object.prototype, which a naive `in` check would have accepted", () => {
    expect(isFailureCategory("toString")).toBe(false);
    expect(isFailureCategory("constructor")).toBe(false);
  });
});

describe("isPermanentFailure", () => {
  it("returns true for the categories no retry can fix", () => {
    expect(isPermanentFailure("anthropic-credit")).toEqual(true);
    expect(isPermanentFailure("auth")).toEqual(true);
    expect(isPermanentFailure("github-permission")).toEqual(true);
    expect(isPermanentFailure("github-workflows-permission")).toEqual(true);
    expect(isPermanentFailure("agent-settings-missing")).toEqual(true);
  });

  it("returns false for a rate limit, which a later attempt can clear", () => {
    expect(isPermanentFailure("anthropic-rate-limit")).toEqual(false);
  });

  it("returns false for infra and unknown, which are worth one retry", () => {
    expect(isPermanentFailure("infra")).toEqual(false);
    expect(isPermanentFailure("unknown")).toEqual(false);
  });

  it("returns true for unclaimed, the queue-timeout class where no pod ever existed to die, so retrying just buys a second wait", () => {
    expect(isPermanentFailure("unclaimed")).toEqual(true);
  });

  it("carries a remediation hint for unclaimed that points at the registry", () => {
    expect(failureHint("unclaimed")).toMatch(/registry/i);
    expect(isFailureCategory("unclaimed")).toBe(true);
  });
});

describe("summarizeFailures", () => {
  it("classifies a workflow-path resource error as github-workflows-permission", () => {
    const { details } = summarizeFailures([
      {
        step: ".github/workflows/lore-ingest.yml",
        error: "Resource not accessible by integration",
      },
    ]);

    expect(details[0]).toMatchObject({
      step: ".github/workflows/lore-ingest.yml",
      category: "github-workflows-permission",
    });
  });

  it("groups by category and counts each in the summary", () => {
    const { summary, details } = summarizeFailures([
      {
        step: ".github/PULL_REQUEST_TEMPLATE.md",
        error: "credit balance is too low",
      },
      { step: ".specify/spec.md", error: "credit balance is too low" },
      {
        step: ".github/workflows/lore-ingest.yml",
        error: "Resource not accessible by integration",
      },
    ]);

    expect(details).toHaveLength(3);
    expect(summary).toMatch(/credit/i);
    expect(summary).toMatch(/\(2/);
    expect(summary).toMatch(/workflows/i);
    expect(summary).toMatch(/\(1/);
  });

  it("returns an empty summary for no failures", () => {
    expect(summarizeFailures([])).toEqual({ summary: "", details: [] });
  });
});

describe("TaskFailure", () => {
  it("carries the summary as message and the structured details", () => {
    const details = [
      {
        step: ".specify/spec.md",
        category: "anthropic-credit" as const,
        error: "credit balance is too low",
        hint: "top up",
      },
    ];
    const err = new TaskFailure("summary text", details);

    expect(err).toBeInstanceOf(Error);
    expect(err.message).toEqual("summary text");
    expect(err.details).toEqual(details);
  });
});

describe("classifyError workflows-permission phrasings", () => {
  it("classifies GitHub's refusing-to-allow workflow message without step context", () => {
    expect(
      classifyError(
        "refusing to allow a GitHub App to create or update workflow `.github/workflows/lore-ingest.yml` without `workflows` permission",
      ).category,
    ).toBe("github-workflows-permission");
  });
});
