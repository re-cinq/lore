import { describe, expect, it } from "vitest";
import { ACME, SPEC } from "./seed.fixtures.js";
import { parseSeed, SeedSchema } from "./seed.js";

const BLOB_HASH = `sha256-${"ab".repeat(32)}`;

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
    "a blob with both text and base64",
    { blobs: { [BLOB_HASH]: { text: "a", base64: "YQ==" } } },
    `invalid seed at blobs.${BLOB_HASH}: give exactly one of text and base64`,
  ],
  [
    "a blob with neither text nor base64",
    { blobs: { [BLOB_HASH]: { mime: "text/plain" } } },
    `invalid seed at blobs.${BLOB_HASH}: give exactly one of text and base64`,
  ],
  [
    "a blob whose key is not a sha256 hash",
    { blobs: { notes: { text: "a" } } },
    "invalid seed at blobs.notes: Invalid key in record",
  ],
  [
    "a visit with no id",
    {
      runs: [
        {
          id: "run-1",
          line: "triage",
          repo: "a/b",
          nodes: [{ name: "gate", visits: [{ id: "" }] }],
        },
      ],
    },
    "invalid seed at runs.0.nodes.0.visits.0.id: Too small: expected string to have >=1 characters",
  ],
  [
    "a key the seed does not have",
    { repositories: {} },
    'invalid seed at the root: Unrecognized key: "repositories"',
  ],
  [
    "a collaborator whose level is owner",
    {
      repos: { "acme/payments": { collaborators: { octocat: "owner" } } },
    },
    'invalid seed at repos.acme/payments.collaborators.octocat: Invalid option: expected one of "admin"|"write"|"read"|"none"',
  ],
];

describe("the fake Lore's seed", () => {
  it("fills an empty seed with no repositories, memories or runs", () => {
    expect(parseSeed({})).toEqual({
      repos: {},
      memories: [],
      runs: [],
      blobs: {},
    });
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
          startItems: {},
          bag: {},
        },
      ],
    });
  });

  it("fills a visit with iteration 1, no close, no needs and no report, and a blob with the mime text/plain", () => {
    const { runs, blobs } = parseSeed({
      runs: [
        {
          id: "run-1",
          line: "triage",
          repo: "acme/payments",
          nodes: [{ name: "gate", visits: [{ id: "visit-1" }] }],
        },
      ],
      blobs: { [BLOB_HASH]: { text: "notes" } },
    });

    expect({ visits: runs[0].nodes[0].visits, blobs }).toEqual({
      visits: [
        {
          id: "visit-1",
          iteration: 1,
          closedAt: null,
          needs: {},
          report: null,
        },
      ],
      blobs: { [BLOB_HASH]: { mime: "text/plain", text: "notes" } },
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

  it("fills a comment with ids numbered from 1 per issue and one default time for both dates, and a repository with no collaborators", () => {
    const { repos } = parseSeed({
      repos: {
        "acme/payments": {
          issues: [
            {
              number: 412,
              title: "t",
              comments: [
                { author: { login: "ana", id: 7 }, body: "first" },
                { author: { login: "ana", id: 7 }, body: "second" },
              ],
            },
            {
              number: 413,
              title: "u",
              comments: [{ author: { login: "bob", id: 8 }, body: "other" }],
            },
          ],
        },
      },
    });
    const [first, other] = repos["acme/payments"].issues;
    const DEFAULT_TIME = "1970-01-01T00:00:00.000Z";

    expect({
      first: first.comments,
      other: other.comments,
      collaborators: repos["acme/payments"].collaborators,
    }).toEqual({
      first: [
        {
          id: 1,
          author: { login: "ana", id: 7 },
          body: "first",
          createdAt: DEFAULT_TIME,
          updatedAt: DEFAULT_TIME,
        },
        {
          id: 2,
          author: { login: "ana", id: 7 },
          body: "second",
          createdAt: DEFAULT_TIME,
          updatedAt: DEFAULT_TIME,
        },
      ],
      other: [
        {
          id: 1,
          author: { login: "bob", id: 8 },
          body: "other",
          createdAt: DEFAULT_TIME,
          updatedAt: DEFAULT_TIME,
        },
      ],
      collaborators: {},
    });
  });
});

describe("the fake Lore's git seed", () => {
  it("fills a repository's git with the default branch main and the visibility private", () => {
    expect(
      parseSeed({ repos: { "acme/payments": { git: {} } } }).repos[
        "acme/payments"
      ].git,
    ).toMatchObject({ defaultBranch: "main", visibility: "private" });
  });

  it("refuses a git visibility of secret, naming the path", () => {
    expect(() =>
      parseSeed({
        repos: { "acme/payments": { git: { visibility: "secret" } } },
      }),
    ).toThrow(
      new Error(
        'invalid seed at repos.acme/payments.git.visibility: Invalid option: expected one of "public"|"private"|"internal"',
      ),
    );
  });
});
