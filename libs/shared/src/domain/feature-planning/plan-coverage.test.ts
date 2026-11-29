import { describe, expect, it } from "vitest";
import {
  citablePlan,
  coverageBrief,
  coverageRoundsSpent,
  planCoverage,
  type PlanView,
} from "./plan-coverage.js";

const PLAN_URL = "https://lore.example/repos/re-cinq/lore/plans/p1";

const VIEW = {
  sections: [
    {
      slot: "intent",
      blocks: [
        {
          id: "b-why",
          type: "paragraph",
          text: "Members pay in their currency.",
        },
        { id: "b-head", type: "heading", text: "Why now" },
        { id: "b-blank", type: "paragraph", text: "  " },
      ],
    },
    {
      slot: "kpis",
      blocks: [{ id: "k-1", type: "kpi", text: "Checkout drop-off under 5%" }],
    },
    {
      slot: "prototype",
      blocks: [{ id: "p-1", type: "prototype", text: "Figma board" }],
    },
    {
      slot: "questions",
      blocks: [
        { id: "q-1", type: "question", text: "Which currencies first?" },
        { id: "a-1", type: "answer", text: "EUR and DKK." },
      ],
    },
  ],
};

describe("citablePlan", () => {
  it("lists the prose, KPI and question blocks with text outside the prototype, each with its link", () => {
    expect(citablePlan(VIEW, PLAN_URL)).toEqual({
      plan_url: PLAN_URL,
      blocks: [
        {
          id: "b-why",
          slot: "intent",
          kind: "paragraph",
          text: "Members pay in their currency.",
          link: `${PLAN_URL}#b-why`,
        },
        {
          id: "k-1",
          slot: "kpis",
          kind: "kpi",
          text: "Checkout drop-off under 5%",
          link: `${PLAN_URL}#k-1`,
        },
        {
          id: "q-1",
          slot: "questions",
          kind: "question",
          text: "Which currencies first?",
          link: `${PLAN_URL}#q-1`,
        },
      ],
    });
  });
});

const ANSWERED_VIEW = {
  sections: [
    {
      slot: "questions",
      blocks: [
        {
          id: "q-mirror",
          type: "question",
          text: "Can a mirror sit in another organization?",
          props: { questionId: "q-cross-org" },
        },
        {
          id: "a-mirror",
          type: "answer",
          text: "Yes, in any connected organization.",
          props: { questionId: "q-cross-org" },
        },
        {
          id: "q-limit",
          type: "question",
          text: "How many mirrors per repository?",
          props: { questionId: "q-mirror-limit" },
        },
        {
          id: "q-name",
          type: "question",
          text: "Who names the mirror?",
          props: { questionId: "q-mirror-name" },
        },
        {
          id: "a-name",
          type: "answer",
          text: "  ",
          props: { questionId: "q-mirror-name" },
        },
      ],
    },
  ],
};

describe("citablePlan — answered questions", () => {
  const { blocks } = citablePlan(ANSWERED_VIEW, PLAN_URL);

  it("gives question q-mirror the answer a person wrote beside it, and no answer to the question nobody answered or the one whose answer is blank", () => {
    expect(blocks.map(({ id, answer }) => ({ id, answer }))).toEqual([
      { id: "q-mirror", answer: "Yes, in any connected organization." },
      { id: "q-limit", answer: undefined },
      { id: "q-name", answer: undefined },
    ]);
  });

  it("counts the answered question as cited once a statement stating its answer ends with the question's link", () => {
    const spec = `- A mirror may sit in any connected organization. ([from plan](${PLAN_URL}#q-mirror))\n`;

    expect(planCoverage(blocks, [spec]).missing.map(({ id }) => id)).toEqual([
      "q-limit",
      "q-name",
    ]);
  });

  it("tells the writer an uncited answered question is settled, with its answer, and an uncited unanswered one is open", () => {
    const brief = coverageBrief({
      total: 3,
      cited: 1,
      missing: blocks.slice(0, 2),
    });

    expect(brief.split("\n").slice(4, 6)).toEqual([
      `- questions (question): Settled question: Can a mirror sit in another organization? Answer: Yes, in any connected organization. — cite ${PLAN_URL}#q-mirror`,
      `- questions (question): Open question: How many mirrors per repository? — cite ${PLAN_URL}#q-limit`,
    ]);
  });
});

describe("citablePlan — which answers settle a question", () => {
  const question = {
    id: "q-1",
    type: "question",
    text: "Which currencies first?",
    props: { questionId: "q-currencies" },
  };
  const answer = (id: string, text: string) => ({
    id,
    type: "answer",
    text,
    props: { questionId: "q-currencies" },
  });

  it("joins the two answers written to one question, trimmed, in the order they stand", () => {
    const view = {
      sections: [
        {
          slot: "questions",
          blocks: [
            question,
            answer("a-1", " EUR. "),
            answer("a-2", "Then DKK."),
          ],
        },
      ],
    };

    expect(citablePlan(view, PLAN_URL).blocks[0]?.answer).toBe(
      "EUR. Then DKK.",
    );
  });

  it("leaves a question open when the only answer with its id stands in another section, as plan.md does", () => {
    const view = {
      sections: [
        { slot: "questions", blocks: [question] },
        { slot: "scope", blocks: [answer("a-1", "EUR.")] },
      ],
    };

    expect(citablePlan(view, PLAN_URL).blocks).toEqual([
      {
        id: "q-1",
        slot: "questions",
        kind: "question",
        text: "Which currencies first?",
        link: `${PLAN_URL}#q-1`,
      },
    ]);
  });
});

describe("citablePlan — a question or an answer with no questionId", () => {
  const answersIn = (blocks: PlanView["sections"][number]["blocks"]) =>
    citablePlan(
      { sections: [{ slot: "questions", blocks }] },
      PLAN_URL,
    ).blocks.map(({ answer }) => answer);

  it("leaves a question open when neither it nor the answer in its section carries a questionId", () => {
    expect(
      answersIn([
        { id: "q-2", type: "question", text: "Which currencies first?" },
        { id: "a-2", type: "answer", text: "EUR." },
      ]),
    ).toEqual([undefined]);
  });

  it("leaves a question open when it and the answer in its section both carry the empty questionId a new block starts with", () => {
    expect(
      answersIn([
        {
          id: "q-2",
          type: "question",
          text: "Which currencies first?",
          props: { questionId: "" },
        },
        { id: "a-2", type: "answer", text: "EUR.", props: { questionId: "" } },
      ]),
    ).toEqual([undefined]);
  });

  it("leaves a question with no questionId open beside an answer that names question q-currencies", () => {
    expect(
      answersIn([
        { id: "q-2", type: "question", text: "Which currencies first?" },
        {
          id: "a-2",
          type: "answer",
          text: "EUR.",
          props: { questionId: "q-currencies" },
        },
      ]),
    ).toEqual([undefined]);
  });
});

describe("planCoverage", () => {
  const { blocks } = citablePlan(VIEW, PLAN_URL);
  const OTHER_PLAN = "https://lore.example/repos/re-cinq/lore/plans/p0";

  it("misses the blocks linked only by another plan or outside a statement's trailing link group", () => {
    const spec = [
      "## Requirements",
      "",
      `- FR-001: Members pay in their currency. ([from plan](${PLAN_URL}#b-why), [validated by pays in EUR](src/pay.test.ts#L4))`,
      `- SC-001: Drop-off stays under 5%. ([from plan](${OTHER_PLAN}#k-1))`,
      `- FR-002: EUR comes first ([from plan](${PLAN_URL}#q-1)) and DKK after.`,
    ].join("\n");

    expect(planCoverage(blocks, [spec])).toEqual({
      total: 3,
      cited: 1,
      missing: [blocks[1], blocks[2]],
    });
  });
});

describe("coverageBrief", () => {
  const { blocks } = citablePlan(VIEW, PLAN_URL);

  it("names each block no statement cites, with its section, text and the link to cite", () => {
    expect(coverageBrief({ total: 3, cited: 2, missing: [blocks[1]] })).toBe(
      [
        "## Plan coverage",
        "",
        "2 of 3 plan blocks are cited by a spec statement. Not cited yet:",
        "",
        `- kpis (kpi): Checkout drop-off under 5% — cite ${PLAN_URL}#k-1`,
        "",
      ].join("\n"),
    );
  });

  it("keeps a block whose text spans two lines on one list line", () => {
    const twoLines = {
      ...blocks[0],
      text: "Members pay\n  in their currency.",
    };

    expect(
      coverageBrief({ total: 1, cited: 0, missing: [twoLines] }).split("\n")[4],
    ).toBe(
      `- intent (paragraph): Members pay in their currency. — cite ${PLAN_URL}#b-why`,
    );
  });

  it("says every block is cited when none is missing", () => {
    expect(coverageBrief({ total: 3, cited: 3, missing: [] })).toBe(
      "## Plan coverage\n\n3 of 3 plan blocks are cited by a spec statement.\n",
    );
  });
});

describe("coverageRoundsSpent", () => {
  const visit = (nodeId: string, outcome: string | null = "success") => ({
    nodeId,
    report: outcome === null ? null : { outcome },
  });

  it("counts the coverage handbacks since the author last acted, not the ones before", () => {
    const visits = [
      visit("spec-coverage", "changes_requested"),
      visit("write"),
      visit("spec-coverage", "changes_requested"),
      visit("merged", "changes_requested"),
      visit("author"),
      visit("analyse-specs"),
      visit("write"),
      visit("spec-coverage", "changes_requested"),
      visit("write"),
      visit("spec-coverage", null),
    ];

    expect(coverageRoundsSpent(visits, "spec-coverage")).toBe(1);
  });

  it("counts only the handbacks of the coverage check it names: 2 of issue-coverage beside 1 of spec-coverage", () => {
    const visits = [
      visit("spec-coverage", "changes_requested"),
      visit("issue-coverage", "changes_requested"),
      visit("decompose"),
      visit("issue-coverage", "changes_requested"),
    ];

    expect(coverageRoundsSpent(visits, "issue-coverage")).toBe(2);
  });
});
