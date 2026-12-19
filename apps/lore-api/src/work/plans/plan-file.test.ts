import { describe, it, expect } from "vitest";
import {
  agentOpsSchema,
  applyOps,
  planToMarkdown,
  templateFor,
} from "@re-cinq/planning-document";
import {
  planMeta,
  planWith,
  textBlock,
} from "@re-cinq/planning-document/testing";
import {
  planAgentView,
  applyPlanFile,
  planMarkdown,
  planSnapshot,
  type PlanFilePorts,
} from "./plan-file.js";
import type { RefineAsk } from "@re-cinq/lore-shared/project/plans/refine-asks.js";
import type { PlanStoryContext } from "@re-cinq/lore-shared/project/plans/plan-story.js";

const META = { ...planMeta("feature", "Faster checkout"), id: "p1" };
const BLOCKS = planWith("feature", {
  intent: [textBlock("paragraph", {}, "Checkout is slow.")],
  scope: [textBlock("paragraph", {}, "Only the web checkout.")],
});
const PLAN_MD = planToMarkdown(BLOCKS, templateFor("feature"));

const PENDING_ASK: RefineAsk = {
  planId: "p1",
  sections: [
    { slot: "intent", title: "Intent", baseHash: "3f9a", inputs: {}, uses: {} },
  ],
  brief: 'Refine the section "Intent" (<!-- slot:intent -->) of the live plan',
};

function recordingPorts(
  pendingAsk: RefineAsk | null = null,
  story: PlanStoryContext | null = null,
) {
  const writes: Array<{ call: string; request: unknown }> = [];
  const ports: PlanFilePorts = {
    livePlan: async () => ({ meta: META, blocks: BLOCKS }),
    story: async () => story,
    refineAsks: {
      pending: () => Promise.resolve(pendingAsk),
      clear: () => Promise.resolve(),
    },
    writer: {
      applyOps: async (request) => {
        writes.push({ call: "applyOps", request });
      },
      proposeChanges: async (request) => {
        writes.push({ call: "proposeChanges", request });

        return [];
      },
      finishRefine: () => Promise.resolve(),
      failRefine: async (request) => {
        writes.push({ call: "failRefine", request });
      },
    },
  };

  return { writes, ports };
}

const edited = PLAN_MD.replace(
  "Checkout is slow.",
  "Checkout p95 is 450 ms; carts are abandoned at payment.",
).replace("Only the web checkout.", "Web and mobile checkout.");

describe("planMarkdown", () => {
  it("renders plan p1 as the plan.md its pod edits, one marked heading per section", async () => {
    const markdown = await planMarkdown("p1", recordingPorts().ports);

    expect({
      intent: markdown.includes("## What we want and why <!-- slot:intent -->"),
      prose: markdown.includes("Checkout is slow."),
    }).toEqual({ intent: true, prose: true });
  });
});

describe("planSnapshot", () => {
  const PLAN = { id: "p1", repo: "re-cinq/lore" };
  const PLAN_URL = "https://lore.example/repos/re-cinq/lore/plans/p1";

  it("reads plan p1 once into its plan.md and the blocks a spec cites under its page", async () => {
    const reads: string[] = [];
    const { ports } = recordingPorts();
    const snapshot = await planSnapshot(
      PLAN,
      { livePlan: (planId) => (reads.push(planId), ports.livePlan(planId)) },
      "https://lore.example",
    );

    expect({
      reads,
      planMarkdown: snapshot.planMarkdown,
      cited: snapshot.citablePlan?.blocks.map((block) => ({
        slot: block.slot,
        text: block.text,
        link: block.link === `${PLAN_URL}#${block.id}`,
      })),
    }).toEqual({
      reads: ["p1"],
      planMarkdown: PLAN_MD,
      cited: [
        { slot: "intent", text: "Checkout is slow.", link: true },
        { slot: "scope", text: "Only the web checkout.", link: true },
      ],
    });
  });

  it("hands the answer a person wrote beside question q-mirror to plan.md and to the question's citable block, and leaves the unanswered question without one", async () => {
    const blocks = planWith("feature", {
      questions: [
        textBlock(
          "question",
          { questionId: "q-mirror" },
          "Can a mirror sit in another organization?",
        ),
        textBlock(
          "answer",
          { questionId: "q-mirror" },
          "Yes, in any connected organization.",
        ),
        textBlock(
          "question",
          { questionId: "q-limit" },
          "How many mirrors per repository?",
        ),
      ],
    });
    const snapshot = await planSnapshot(
      PLAN,
      { livePlan: async () => ({ meta: META, blocks }) },
      "https://lore.example",
    );

    expect({
      planMd: snapshot.planMarkdown.includes(
        "Yes, in any connected organization.",
      ),
      cited: snapshot.citablePlan?.blocks.map(({ kind, text, answer }) => ({
        kind,
        text,
        answer,
      })),
    }).toEqual({
      planMd: true,
      cited: [
        {
          kind: "question",
          text: "Can a mirror sit in another organization?",
          answer: "Yes, in any connected organization.",
        },
        {
          kind: "question",
          text: "How many mirrors per repository?",
          answer: undefined,
        },
      ],
    });
  });

  it("hands sketch m-flow-1 to plan.md as a mockup-mermaid fence in the Prototype section and cites only the prose", async () => {
    const [addMockup] = agentOpsSchema.parse([
      {
        op: "add-mockup",
        mockup: {
          mockupId: "m-flow-1",
          kind: "flow",
          format: "mermaid",
          caption: "Run of the loop",
          markup: "flowchart LR\n  pick --> implement",
        },
      },
    ]);
    const sketched = applyOps(BLOCKS, [addMockup]);
    const snapshot = await planSnapshot(
      PLAN,
      { livePlan: async () => ({ meta: META, blocks: sketched }) },
      "https://lore.example",
    );
    const prototype = snapshot.planMarkdown.split("<!-- slot:prototype -->")[1];

    expect({
      fence: prototype?.includes(
        "```mockup-mermaid\nflowchart LR\n  pick --> implement\n```",
      ),
      cited: snapshot.citablePlan?.blocks.map((block) => block.slot),
    }).toEqual({ fence: true, cited: ["intent", "scope"] });
  });

  it("answers the plan's unresolved findings with their slot and severity, and not the resolved one", async () => {
    const withFindings = planWith("feature", {
      intent: [
        textBlock(
          "finding",
          {
            findingId: "f-ground-9k2",
            severity: "warning",
            why: "The plan names it as code that already exists.",
            resolved: false,
          },
          "This section names `ToolResponse`.",
        ),
        textBlock("paragraph", {}, "Checkout is slow."),
      ],
      scope: [
        textBlock(
          "finding",
          {
            findingId: "f-settled",
            severity: "blocker",
            why: "",
            resolved: true,
          },
          "Already dealt with.",
        ),
      ],
    });
    const snapshot = await planSnapshot(
      PLAN,
      { livePlan: async () => ({ meta: META, blocks: withFindings }) },
      "https://lore.example",
    );

    expect(snapshot.openFindings).toEqual([
      {
        findingId: "f-ground-9k2",
        slot: "intent",
        severity: "warning",
        text: "This section names `ToolResponse`.",
        why: "The plan names it as code that already exists.",
      },
    ]);
  });

  it("leaves the citable blocks out when the deployment names no web UI", async () => {
    const snapshot = await planSnapshot(
      PLAN,
      recordingPorts().ports,
      undefined,
    );

    expect(snapshot).toEqual({ planMarkdown: PLAN_MD, openFindings: [] });
  });
});

describe("applyPlanFile", () => {
  it("applies a draft's edited intent and scope as the planning agent's edits, one block each", async () => {
    const { writes, ports } = recordingPorts();

    await applyPlanFile(
      "p1",
      { actor: "planning-agent", markdown: edited, refine: null },
      ports,
    );

    expect(writes).toMatchObject([
      {
        call: "applyOps",
        request: {
          planId: "p1",
          actor: "planning-agent",
          ops: [
            {
              op: "replace-block",
              slot: "intent",
              block: {
                type: "paragraph",
                content: [
                  {
                    text: "Checkout p95 is 450 ms; carts are abandoned at payment.",
                  },
                ],
              },
            },
            {
              op: "replace-block",
              slot: "scope",
              block: {
                type: "paragraph",
                content: [{ text: "Web and mobile checkout." }],
              },
            },
          ],
        },
      },
    ]);
  });

  it("proposes no change for a Refine the agent answered by leaving its section as it was", async () => {
    const { writes, ports } = recordingPorts();

    await applyPlanFile(
      "p1",
      {
        actor: "planning-agent",
        markdown: PLAN_MD,
        refine: { slot: "intent", baseHash: "3f9a" },
      },
      ports,
    );

    expect(writes).toMatchObject([
      {
        call: "proposeChanges",
        request: { asked: { slot: "intent" }, ops: [] },
      },
    ]);
  });

  it("proposes each paragraph the pass changed as its own change, for a person to take where it lands", async () => {
    const { writes, ports } = recordingPorts();

    await applyPlanFile(
      "p1",
      {
        actor: "planning-agent",
        markdown: edited,
        refine: {
          slot: "intent",
          baseHash: "3f9a",
          uses: { questions: ["q1"] },
        },
      },
      ports,
    );

    expect(writes).toMatchObject([
      {
        call: "proposeChanges",
        request: {
          planId: "p1",
          asked: { slot: "intent", baseHash: "3f9a" },
          uses: { questions: ["q1"], comments: [] },
          ops: [
            { op: "replace-block", slot: "intent" },
            { op: "replace-block", slot: "scope" },
          ],
        },
      },
    ]);
  });

  it("refuses a plan.md whose only change it cannot read, writing nothing", async () => {
    const { writes, ports } = recordingPorts();
    const broken = `${PLAN_MD}\n## Rollout <!-- slot:custom-nowhere -->\n\nWaves.\n`;

    await expect(
      applyPlanFile(
        "p1",
        { actor: "planning-agent", markdown: broken, refine: null },
        ports,
      ),
    ).rejects.toMatchObject({ output: { statusCode: 400 } });
    expect(writes).toEqual([]);
  });
});

describe("planAgentView — the pending Refine", () => {
  it("names the section a person is waiting on, with what the agent is told to do", async () => {
    const { ports } = recordingPorts(PENDING_ASK);

    const view = await planAgentView("p1", ports);

    expect(view.refine).toEqual({
      sections: [{ slot: "intent", title: "Intent" }],
      slot: "intent",
      title: "Intent",
      brief: PENDING_ASK.brief,
    });
  });

  it("lists the intent and scope sections of a Refine all, the first also as slot and title", async () => {
    const { ports } = recordingPorts({
      ...PENDING_ASK,
      sections: [
        ...PENDING_ASK.sections,
        {
          slot: "scope",
          title: "Scope",
          baseHash: "77b1",
          inputs: {},
          uses: {},
        },
      ],
    });

    const view = await planAgentView("p1", ports);

    expect(view.refine).toEqual({
      sections: [
        { slot: "intent", title: "Intent" },
        { slot: "scope", title: "Scope" },
      ],
      slot: "intent",
      title: "Intent",
      brief: PENDING_ASK.brief,
    });
  });

  it("names no section when nobody asked, so a first draft reads the plan alone", async () => {
    const { ports } = recordingPorts();

    expect(await planAgentView("p1", ports)).not.toHaveProperty("refine");
  });
});

const STORY: PlanStoryContext = {
  number: 12,
  url: "https://github.com/re-cinq/lore/issues/12",
  title: "Faster checkout",
  state: "open",
  body: "Shoppers leave at the price step.",
};

describe("planAgentView — the user story", () => {
  it("hands the agent user story #12 beside the plan's sections", async () => {
    const { ports } = recordingPorts(null, STORY);

    expect((await planAgentView("p1", ports)).story).toEqual(STORY);
  });

  it("hands the agent no story for a plan without one", async () => {
    const { ports } = recordingPorts();

    expect(await planAgentView("p1", ports)).not.toHaveProperty("story");
  });
});
