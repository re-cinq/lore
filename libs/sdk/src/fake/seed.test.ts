import { describe, expect, it } from "vitest";
import { ACME, SPEC } from "./seed.fixtures.js";
import { parseSeed, SeedSchema } from "./seed.js";

const INVALID: Array<[string, unknown, string]> = [
  [
    "an issue numbered zero",
    { repos: { "acme/payments": { issues: [{ number: 0, title: "t" }] } } },
    "invalid seed at repos.acme/payments.issues.0.number: Too small: expected number to be >0",
  ],
  [
    "a repository that is not owner/name",
    { repos: { payments: {} } },
    "invalid seed at repos.payments: Invalid key in record",
  ],
  [
    "a loop lore-api does not have",
    { repos: { "acme/payments": { loops: { deploy: { enabled: true } } } } },
    'invalid seed at repos.acme/payments.loops: Unrecognized key: "deploy"',
  ],
  [
    "a spec with no coverage",
    {
      repos: {
        "acme/payments": { specs: [{ ...SPEC, coverage: undefined }] },
      },
    },
    "invalid seed at repos.acme/payments.specs.0: is not a trace document as lore-api answers one",
  ],
  [
    "a task with no status",
    {
      repos: { "acme/payments": { tasks: [{ id: "task-1" }] } },
    },
    "invalid seed at repos.acme/payments.tasks.0.description: Invalid input: expected string, received undefined",
  ],
  [
    "a plan whose status is merged",
    {
      repos: {
        "acme/payments": {
          plans: [{ id: "plan-1", title: "t", status: "merged" }],
        },
      },
    },
    'invalid seed at repos.acme/payments.plans.0.status: Invalid option: expected one of "draft"|"in-review"|"approved"|"superseded"',
  ],
  [
    "a plan whose type is epic",
    {
      repos: {
        "acme/payments": {
          plans: [{ id: "plan-1", title: "t", type: "epic" }],
        },
      },
    },
    'invalid seed at repos.acme/payments.plans.0.type: Invalid option: expected one of "feature"|"ui-change"|"performance"|"refactor"|"incident-response"',
  ],
  [
    "a list",
    [],
    "invalid seed at the root: Invalid input: expected object, received array",
  ],
  [
    "a knowledge item of the kind code",
    {
      repos: {
        "acme/payments": {
          knowledge: [{ kind: "code", key: "a", content: "" }],
        },
      },
    },
    'invalid seed at repos.acme/payments.knowledge.0.kind: Invalid option: expected one of "docs"|"coverage"|"history"|"issues"|"memories"|"episodes"',
  ],
  [
    "a knowledge item with an empty key",
    {
      repos: {
        "acme/payments": {
          knowledge: [{ kind: "docs", key: "", content: "" }],
        },
      },
    },
    "invalid seed at repos.acme/payments.knowledge.0.key: Too small: expected string to have >=1 characters",
  ],
  [
    "a key the seed does not have",
    { repositories: {} },
    'invalid seed at the root: Unrecognized key: "repositories"',
  ],
];

describe("the fake Lore's seed", () => {
  it("fills an empty seed with no repositories, memories or runs", () => {
    expect(parseSeed({})).toEqual({ repos: {}, memories: [], runs: [] });
  });

  it("fills issue 412 with state open and no labels, and plan-1 with type feature in review", () => {
    const { issues, plans } = parseSeed(ACME).repos["acme/payments"];

    expect({ issue: issues[0], plan: plans[0] }).toEqual({
      issue: {
        number: 412,
        title: "Retry webhooks",
        body: "Stripe retries for 3 days.",
        state: "open",
        labels: [],
      },
      plan: {
        id: "plan-1",
        title: "Webhook retries",
        type: "feature",
        status: "in-review",
        createdBy: "seed",
      },
    });
  });

  it.each(INVALID)("refuses %s, naming the path", (_case, seed, message) => {
    expect(() => parseSeed(seed)).toThrow(new Error(message));
  });

  it("fills a memory with the agent seed, and a run with status finished and no stations", () => {
    const { memories, runs } = parseSeed({
      memories: [{ key: "on-call", value: "Ana" }],
      runs: [{ id: "run-1", line: "triage", repo: "acme/payments" }],
    });

    expect({ memories, runs }).toEqual({
      memories: [{ key: "on-call", value: "Ana", agent_id: "seed" }],
      runs: [
        {
          id: "run-1",
          line: "triage",
          repo: "acme/payments",
          status: "finished",
          outcome: null,
          nodes: [],
        },
      ],
    });
  });

  it("keeps the three knowledge items of acme/payments, and no knowledge key for a repository seeded with none", () => {
    const { repos } = parseSeed({
      repos: { ...ACME.repos, "acme/billing": {} },
    });

    expect({
      payments: repos["acme/payments"].knowledge?.map(({ key }) => key),
      billing: "knowledge" in repos["acme/billing"],
    }).toEqual({
      payments: ["doc:specs/webhooks/spec.md", "issue:413", "commit:1e7912b"],
      billing: false,
    });
  });

  it("exports the schema that accepts the seed parseSeed accepts", () => {
    expect(SeedSchema.safeParse(ACME).success).toBe(true);
  });
});
