import type { Seed } from "./seed.js";

export const NOW = "2026-12-04T10:00:00.000Z";

/** Blobs of the fake floor, named by the hash a run refers to them by. */
export const NOTES_HASH = `sha256-${"ab".repeat(32)}`;
export const PATCH_HASH = `sha256-${"cd".repeat(32)}`;
export const UNREFERENCED_HASH = `sha256-${"ef".repeat(32)}`;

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
      git: {
        branches: { "lore/412": "abc123" },
        files: { main: { "README.md": "# Payments" } },
        commits: {
          main: [
            {
              sha: "def456",
              message: "fix: dedupe webhooks",
              date: NOW,
              files: [{ filename: "src/webhooks.ts", status: "modified" }],
            },
          ],
        },
        comparisons: {
          "main...lore/412": {
            ahead: 2,
            behind: 0,
            files: [{ filename: "src/webhooks.ts", status: "modified" }],
          },
        },
        pulls: [
          {
            number: 7,
            title: "Retry webhooks",
            state: "open",
            branch: "lore/412",
          },
        ],
        checks: {
          abc123: {
            checkRuns: [
              {
                id: 11,
                name: "test",
                status: "completed",
                conclusion: "success",
                app: "github-actions",
              },
            ],
            statuses: [],
          },
        },
      },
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
        {
          name: "gate",
          visits: [
            {
              id: "visit-1",
              closedAt: "2026-12-04T09:30:00.000Z",
              needs: { branch: "lore/412" },
              report: { outcome: "rejected", produced: { head_sha: "abc123" } },
            },
            { id: "visit-2", iteration: 2, needs: { diff: PATCH_HASH } },
          ],
        },
      ],
      startItems: {
        issue_url: {
          kind: "value",
          ref: "https://github.com/acme/payments/issues/412",
          by: "acme-bot",
        },
        branch: { kind: "git", ref: "lore/412", by: "lore", sha: "abc123" },
      },
      bag: {
        review_notes: { kind: "file", ref: NOTES_HASH, by: "tdd-round" },
      },
    },
    { id: "run-2", line: "code-review", repo: "acme/billing" },
  ],
  blobs: {
    [NOTES_HASH]: { text: "Retry on 5xx only." },
    [PATCH_HASH]: {
      mime: "application/octet-stream",
      base64: "AAH/",
    },
    [UNREFERENCED_HASH]: { text: "Nobody refers to this." },
  },
};
