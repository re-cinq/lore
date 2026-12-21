import { describe, it, expect } from "vitest";
import {
  approvedBrief,
  draftBrief,
  openPrBrief,
  refineAllBrief,
  refineBrief,
  revisedBrief,
} from "./plan-briefs.js";

const PLAN = { title: "Faster checkout" };

const FINDING = {
  findingId: "f-ground-9k2",
  slot: "scope",
  severity: "warning" as const,
  text: "This section names `ToolResponse`, which is not on the default branch.",
  why: "The plan names it as code that already exists.",
};

const REQUEST = {
  actor: "ana",
  slot: "intent",
  title: "Intent",
  baseHash: "3f9a",
  inputs: { answered: [], resolved: [] },
  uses: { questions: [], comments: [] },
};

const SETTLED_RULE =
  "Write each answered question's answer into the plan. Read each resolved thread to its last message: what it settles is where it ends, not how it starts. Do what the people in it agreed should be done. Where they did the work themselves, said they will, or agreed nothing is needed, or where the plan already holds what they asked for, change nothing for that thread and name it in your final message. One whose outcome is unclear, or that you cannot use, ask about with `add-question` rather than guess: a refine that ends still marks every one of these used.";

const THREAD_BEN_DID_IT = {
  actor: "ana",
  slot: "prototype",
  title: "Prototype",
  baseHash: "3f9a",
  inputs: {
    answered: [],
    resolved: [
      {
        commentId: "c2",
        said: [
          { author: "Ana", text: "We need a section per station." },
          { author: "Ben", text: "I wrote it under Constraints." },
        ],
      },
    ],
  },
  uses: { questions: [], comments: ["c2"] },
};

describe("plan briefs", () => {
  it("asks for a draft of Faster checkout in plan.md with what the author knows", () => {
    expect(draftBrief(PLAN, "Mobile users drop off.")).toEqual(
      [
        'Draft the plan "Faster checkout" in plan.md.',
        "",
        "What the author already knows:",
        "Mobile users drop off.",
      ].join("\n"),
    );
  });

  it("asks to refine the Intent section of the live plan by its slot marker, to add the sections a settled answer asks for, to remove the refined section with remove-section rather than empty it when a settled comment or answered question asks it to go, to follow one into the sections it makes wrong, and to contradict nothing, since its edits land unreviewed", () => {
    const request = {
      actor: "ana",
      slot: "intent",
      title: "Intent",
      baseHash: "3f9a",
      inputs: { answered: [], resolved: [] },
      uses: { questions: [], comments: [] },
    };

    expect(refineBrief(PLAN, request)).toEqual(
      'Refine the section "Intent" (<!-- slot:intent -->) of the live plan "Faster checkout", building on its answered questions and resolved comments. Where a settled answer asks for structure the plan lacks — a section per item, say — add those sections with `add-section`, placed after this one, rather than writing them into this section. Where a settled comment or answered question asks for this section to go, remove it with `remove-section` instead of emptying it. Change another existing section ONLY where one of those settled answers makes what it says wrong, or where a finding listed below is on it. Your edits land in the live plan as you make them, and nobody accepts them first: never write a claim that another section or a settled answer contradicts, and ask with `add-question` where you disagree with one. Leave every other section exactly as it is.',
    );
  });

  it("lists no settled answer when the editor hands the ask inputs of a shape it does not know, rather than refusing the Refine", () => {
    expect(refineBrief(PLAN, { ...REQUEST, inputs: "answered" })).toEqual(
      refineBrief(PLAN, REQUEST),
    );
  });

  it("lists answered question q-target and resolved thread c1 by id, each on one line, to write the answer in and to act on where the thread ends", () => {
    const request = {
      actor: "ana",
      slot: "intent",
      title: "Intent",
      baseHash: "3f9a",
      inputs: {
        answered: [
          {
            questionId: "q-target",
            question: "Which number do we stop at?",
            answer: "300 ms",
          },
        ],
        resolved: [
          {
            commentId: "c1",
            said: [
              { author: "Ben", text: "Keep the cache\n- under a minute." },
            ],
          },
        ],
      },
      uses: { questions: ["q-target"], comments: ["c1"] },
    };

    expect(refineBrief(PLAN, request).split("\n\n").slice(1)).toEqual([
      [
        SETTLED_RULE,
        '- Answered q-target: "Which number do we stop at?" — 300 ms',
        '- Resolved thread c1: Ben: "Keep the cache - under a minute."',
      ].join("\n"),
    ]);
  });

  it("lists Ana's ask and Ben's reply of resolved thread c2 on one line, in the order they were said", () => {
    expect(refineBrief(PLAN, THREAD_BEN_DID_IT).split("\n").at(-1)).toEqual(
      '- Resolved thread c2: Ana: "We need a section per station." Ben: "I wrote it under Constraints."',
    );
  });

  it("tells the agent to change nothing for thread c2, where Ben says he wrote the section himself", () => {
    expect(refineBrief(PLAN, THREAD_BEN_DID_IT)).toContain(
      "Where they did the work themselves, said they will, or agreed nothing is needed, or where the plan already holds what they asked for, change nothing for that thread",
    );
  });

  it("tells the agent to ask about thread c2 rather than guess when its outcome is unclear", () => {
    expect(refineBrief(PLAN, THREAD_BEN_DID_IT)).toContain(
      "One whose outcome is unclear, or that you cannot use, ask about with `add-question` rather than guess",
    );
  });

  it("names the Intent and Scope sections by slot marker in one brief, each with its own settled answers, and keeps the rules of a single Refine", () => {
    const scope = {
      slot: "scope",
      title: "In and out of scope",
      baseHash: "77b1",
      inputs: {
        answered: [
          { questionId: "q-out", question: "Is mobile in?", answer: "Yes" },
        ],
        resolved: [],
      },
      uses: { questions: ["q-out"], comments: [] },
    };
    const sections = [{ ...REQUEST }, scope];

    expect(refineAllBrief(PLAN, sections).split("\n\n")).toEqual([
      expect.stringMatching(
        /^Refine these sections of the live plan "Faster checkout" in this one pass: "Intent" \(<!-- slot:intent -->\), "In and out of scope" \(<!-- slot:scope -->\), building on their answered questions and resolved comments\. .*remove-section.*Leave every other section exactly as it is\.$/,
      ),
      [SETTLED_RULE, '- Answered q-out on `scope`: "Is mobile in?" — Yes'].join(
        "\n",
      ),
    ]);
  });

  it("briefs a spec pass after spec PR #7 merged as an amendment of what is on main", () => {
    expect(revisedBrief(PLAN, 7)).toEqual(
      'The approved plan "Faster checkout" is in plan.md. It is settled: map it onto this repository\'s specs; do not re-open it. The specs on main were written from an earlier version of this plan (spec PR #7); amend them to say what the plan says now, and leave what still holds alone.',
    );
  });

  it("briefs a spec pass while spec PR #7 is still open as an amendment of the specs on its branch", () => {
    expect(openPrBrief(PLAN, 7)).toEqual(
      'The approved plan "Faster checkout" is in plan.md. It is settled: map it onto this repository\'s specs; do not re-open it. Spec PR #7 is open on this branch with the specs an earlier pass wrote; amend them to say what the plan says now, and leave what still holds alone.',
    );
  });

  it("hands the approved plan to the spec work as the settled plan.md", () => {
    expect(approvedBrief(PLAN)).toEqual(
      'The approved plan "Faster checkout" is in plan.md. It is settled: map it onto this repository\'s specs; do not re-open it.',
    );
  });

  it("lists finding f-ground-9k2 on scope by id with why, and says to fix the section rather than the finding block", () => {
    expect(
      refineBrief(PLAN, REQUEST, [FINDING]).split("\n\n").slice(1),
    ).toEqual([
      [
        "Findings on this plan, each one something it says that does not hold. Fix the section a finding names so it no longer holds, even where that is not the section you were asked to refine. Leave the finding block itself alone: the check that wrote it clears it, not you. One you think is wrong, say so with `add-question` on its section and change nothing there.",
        "- Finding f-ground-9k2 on `scope` (warning): This section names `ToolResponse`, which is not on the default branch. — The plan names it as code that already exists.",
      ].join("\n"),
    ]);
  });

  it("says nothing about findings when the plan carries none", () => {
    expect(refineBrief(PLAN, REQUEST, [])).toEqual(refineBrief(PLAN, REQUEST));
  });

  it("gives a draft the plan's findings too, since Regenerate is the other pass its people ask for", () => {
    expect(draftBrief(PLAN, "Mobile users drop off.", [FINDING])).toContain(
      "- Finding f-ground-9k2 on `scope` (warning):",
    );
  });
});

describe("the first draft's brief", () => {
  it("asks for a draft from the title, and to ask what is needed, when the author's brief is empty", () => {
    expect(draftBrief(PLAN, "  ")).toEqual(
      [
        'Draft the plan "Faster checkout" in plan.md.',
        "",
        "What the author already knows:",
        "(nothing yet — draft from the title and ask what you need)",
      ].join("\n"),
    );
  });
});
