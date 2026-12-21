import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkedToolHandlers,
  toolHandlers,
} from "../shared/tool-test-helpers.js";
import { registerPlanRunStartTools } from "./plan-run-starts.js";

const fetchMock = vi.fn();
const tools = toolHandlers(registerPlanRunStartTools, "agent");
const ID = "b4b2026f-1111-2222-3333-444455556666";
const API = "https://lore-api.example.com";
const BASE = `${API}/api/repos/acme/shop/plans/${ID}`;
const ONBOARDED = {
  ok: true,
  json: async () => ({ repos: [{ full_name: "acme/shop" }], total: 1 }),
};
const STARTED = { ok: true, json: async () => ({ run_id: "run-7" }) };
const BUSY = {
  ok: false,
  status: 409,
  text: async () => "the planning agent is still writing",
  json: async () => ({}),
};
const PLAN_META = {
  ok: true,
  json: async () => ({ id: ID, status: "approved" }),
};
const RUN_STEPS: Array<[string, string, object, string]> = [
  ["lore_plan_refine", "refine-all", { actor: "@me" }, "being refined"],
  ["lore_plan_prototype", "prototype", { actor: "@me" }, "being drawn"],
  ["lore_plan_validate", "validate", { actor: "@me" }, "being checked"],
];
const STATE_STEPS: Array<[string, string, object, string]> = [
  [
    "lore_plan_approve",
    "approve",
    { approvedBy: "@me" },
    "is approved and its spec is being written for plan b4b2026f-1111-2222-3333-444455556666 in acme/shop. lore_list_runs with line plan-approve shows the run",
  ],
  [
    "lore_plan_reopen",
    "reopen",
    { reopenedBy: "@me" },
    "open for writing again for plan b4b2026f-1111-2222-3333-444455556666 in acme/shop. Read it with lore_plan_read.",
  ],
];
const STEPS = [...RUN_STEPS, ...STATE_STEPS];
const PLAN = { repo: "Acme/Shop", plan_id: ID };
const DRAFT = { ...PLAN, known: "Checkout is slow." };
const EVERY_TOOL = ["lore_plan_draft", ...STEPS.map(([tool]) => tool)];
const checked = checkedToolHandlers(registerPlanRunStartTools, "agent");

describe("the plan tools that take a step of the planning flow", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("LORE_API_URL", API);
    vi.stubEnv("LORE_INGEST_TOKEN", "tok");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(STATE_STEPS)(
    "%s asks lore's own plan route %s once as the signed-in person and, as lore-api answers the plan and names no run, says where to look",
    async (tool, verb, payload, says) => {
      answering(ONBOARDED, PLAN_META);

      const result = await tools[tool](PLAN);

      expect({ writes: writes(), text: result.content[0].text }).toEqual({
        writes: [[`${BASE}/${verb}`, payload]],
        text: expect.stringContaining(says),
      });
    },
  );

  it("starts no first draft when the plan's intent cannot be read, and says so", async () => {
    answering(ONBOARDED);
    fetchMock.mockResolvedValue(BUSY);

    const result = await tools["lore_plan_draft"](PLAN);

    expect({ writes: writes().length, text: result.content[0].text }).toEqual({
      writes: 0,
      text: expect.stringMatching(
        /^Could not read the intent of plan .*Nothing was started\./,
      ),
    });
  });

  it("names what the plan still lacks when lore-api refuses the approval with problems", async () => {
    answering(ONBOARDED, {
      ok: false,
      status: 409,
      text: async () =>
        JSON.stringify({
          error: "plan is not ready",
          problems: [
            { slot: "prototype", message: "needs a prototype or a sketch" },
          ],
        }),
      json: async () => ({}),
    });

    const result = await tools["lore_plan_approve"](PLAN);

    expect(result.content[0].text).toMatch(
      /plan is not ready.* \(prototype: needs a prototype or a sketch\)\. Nothing was started\.$/,
    );
  });

  it.each(RUN_STEPS)(
    "%s asks lore's own plan route %s once as the signed-in person, under the name Lore holds for the repository, and says what now happens and which run to follow",
    async (tool, verb, payload, says) => {
      answering(ONBOARDED, STARTED);

      const result = await tools[tool](PLAN);

      expect({ writes: writes(), text: result.content[0].text }).toEqual({
        writes: [[`${BASE}/${verb}`, payload]],
        text: expect.stringMatching(
          new RegExp(`${says}.* for plan ${ID} in acme/shop \\(run run-7\\)`),
        ),
      });
    },
  );

  it("starts the first draft from the plan's intent when the caller names nothing more, and from what the caller says when they do", async () => {
    answering(ONBOARDED, intentView(["Checkout is slow.", "Tax call."]), {
      ok: true,
      json: async () => ({ task_id: "task-3" }),
    });
    const fromIntent = await tools["lore_plan_draft"](PLAN);
    const first = writes();

    fetchMock.mockReset();
    answering(ONBOARDED, STARTED);
    await tools["lore_plan_draft"]({ ...PLAN, known: "Only this." });

    expect({
      first,
      second: writes(),
      text: fromIntent.content[0].text,
    }).toEqual({
      first: [
        [
          `${BASE}/drafting`,
          { createdBy: "@me", known: "Checkout is slow.\n\nTax call." },
        ],
      ],
      second: [[`${BASE}/drafting`, { createdBy: "@me", known: "Only this." }]],
      text: `The first draft is being written for plan ${ID} in acme/shop (run task-3). lore_get_run shows how far it is; read the plan with lore_plan_read when it has finished.`,
    });
  });

  it.each(EVERY_TOOL)(
    "%s says why lore-api did not do it, that nothing was started, and asks no second time",
    async (tool) => {
      answering(ONBOARDED);
      fetchMock.mockResolvedValue(BUSY);

      const result = await tools[tool](DRAFT);

      expect({ writes: writes().length, text: result.content[0].text }).toEqual(
        {
          writes: 1,
          text: expect.stringMatching(
            new RegExp(
              `^Lore did not do it for plan ${ID}: .*the planning agent is still writing.*\\. Nothing was started\\.$`,
            ),
          ),
        },
      );
    },
  );

  it.each(EVERY_TOOL)(
    "%s asks once when no answer comes, and sends the person to look before another try",
    async (tool) => {
      answering(ONBOARDED);
      fetchMock.mockRejectedValue(new Error("socket hang up"));

      const result = await tools[tool](DRAFT);

      expect({ writes: writes().length, text: result.content[0].text }).toEqual(
        {
          writes: 1,
          text: expect.stringMatching(
            /^Lore did not answer whether it was done .*Check lore_plan_list and lore_list_runs before trying again\.$/,
          ),
        },
      );
    },
  );

  it("starts the first draft with an empty brief for a plan that has no intent, which lore-api then drafts from the title", async () => {
    answering(ONBOARDED, intentView([]), STARTED);

    await tools["lore_plan_draft"](PLAN);

    expect(writes()).toEqual([
      [`${BASE}/drafting`, { createdBy: "@me", known: "" }],
    ]);
  });

  it.each(EVERY_TOOL)(
    "%s refuses a plan id that is a path, and a call without a repository, before lore-api is asked",
    async (tool) => {
      const asPath = await Promise.allSettled(
        [".", "..", ""].map((plan_id) =>
          checked[tool]({ repo: "acme/shop", plan_id }),
        ),
      );
      const noRepo = await Promise.allSettled([checked[tool]({ plan_id: ID })]);

      expect({
        asPath: asPath.map((outcome) => outcome.status),
        noRepo: noRepo.map((outcome) => outcome.status),
        asked: fetchMock.mock.calls.length,
      }).toEqual({
        asPath: ["rejected", "rejected", "rejected"],
        noRepo: ["rejected"],
        asked: 0,
      });
    },
  );

  it("takes no step on a plan of a repository Lore has not onboarded", async () => {
    answering(ONBOARDED);

    const result = await tools["lore_plan_approve"]({
      ...PLAN,
      repo: "acme/other",
    });

    expect({ writes: writes().length, text: result.content[0].text }).toEqual({
      writes: 0,
      text: expect.stringContaining("acme/other is not onboarded into Lore"),
    });
  });

  it("tells the caller of every run-starting step that it uses paid model calls and needs the person's yes first, and of the approval that it is the costliest and what follows only after the merge", () => {
    const described: Record<string, string> = {};

    registerPlanRunStartTools(
      {
        tool(name: string, description: string) {
          described[name] = description;
        },
      } as never,
      "agent",
    );

    const approve = described["lore_plan_approve"];

    expect({
      paid: Object.keys(described).filter((name) =>
        described[name].includes("paid model calls"),
      ),
      asksFirst: Object.keys(described).filter((name) =>
        /have their yes before calling|only on the person's explicit word/.test(
          described[name],
        ),
      ),
      costliest: approve.includes("costliest step"),
      afterTheMerge:
        /is not started here: once a person merges the spec pull request Lore files its tickets, and where the repository's implementation loop is on it builds them to pull requests/.test(
          approve,
        ),
      reopen: described["lore_plan_reopen"].includes("Starts no run"),
    }).toEqual({
      paid: RUN_STARTING,
      asksFirst: RUN_STARTING,
      costliest: true,
      afterTheMerge: true,
      reopen: true,
    });
  });
});

const RUN_STARTING = [
  "lore_plan_draft",
  "lore_plan_refine",
  "lore_plan_prototype",
  "lore_plan_validate",
  "lore_plan_approve",
];

function intentView(paragraphs: string[]) {
  return {
    ok: true,
    json: async () => ({
      sections: [
        { slot: "intent", blocks: paragraphs.map((text) => ({ text })) },
        { slot: "scope", blocks: [{ text: "not this" }] },
      ],
    }),
  };
}

function answering(...answers: object[]) {
  for (const answer of answers) {
    fetchMock.mockResolvedValueOnce(answer);
  }
}

function writes(): Array<[string, unknown]> {
  return fetchMock.mock.calls
    .filter(([, opts]) => (opts as { method?: string })?.method === "POST")
    .map(([url, opts]) => [
      url as string,
      JSON.parse((opts as { body: string }).body),
    ]);
}
