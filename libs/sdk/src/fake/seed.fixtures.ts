import type { Seed } from "./seed.js";

export const NOW = "2026-12-04T10:00:00.000Z";

export const SPEC = {
  filePath: "specs/webhooks/spec.md",
  title: "Webhooks",
  description: "How webhooks are retried",
  sections: [],
  statements: [],
  coverage: { testable: 0, covered: 0, untestable: 0, ratio: 0 },
};

export const TASK = {
  id: "task-1",
  description: "Onboard acme/payments",
  task_type: "onboard",
  status: "running",
  agent_id: null,
  pr_url: null,
  created_at: NOW,
};

export const ACME: Seed = {
  repos: {
    "acme/payments": {
      team: "billing",
      context: "Stripe retries a webhook for 3 days.",
      tasks: [TASK, { ...TASK, id: "task-2" }],
      loops: {
        review: { enabled: true },
        implementation: { enabled: true, paused: "out of model credit" },
      },
      plans: [
        { id: "plan-1", title: "Webhook retries" },
        { id: "plan-2", title: "Old plan", status: "superseded" },
      ],
      issues: [
        {
          number: 412,
          title: "Retry webhooks",
          body: "Stripe retries for 3 days.",
        },
        {
          number: 413,
          title: "Dedupe webhooks",
          body: "Dedupe on event id.",
          state: "closed",
          labels: ["lore-managed", "priority:high"],
        },
      ],
      specs: [SPEC],
      knowledge: [
        {
          kind: "docs",
          key: "doc:specs/webhooks/spec.md",
          content: "# Webhooks\n\nStripe retries a webhook for 3 days.",
        },
        {
          kind: "issues",
          key: "issue:413",
          content: "Dedupe webhooks on event id.",
        },
        {
          kind: "history",
          key: "commit:1e7912b",
          content: "fix: dedupe webhooks before the retry",
        },
      ],
    },
  },
  memories: [
    { key: "gotchas/webhooks", value: "Dedupe webhook retries on event id." },
    { key: "deploys", value: "Deploys run on Tuesdays.", agent_id: "ana" },
  ],
  runs: [
    {
      id: "run-1",
      line: "implementation-loop",
      repo: "acme/payments",
      status: "running",
      nodes: [
        { name: "tdd-round", outcome: "success", logs: "3 tests pass" },
        { name: "await-ci" },
      ],
    },
    { id: "run-2", line: "code-review", repo: "acme/billing" },
  ],
};
