import { describe, it, expect } from "vitest";
import { decideIssueWork } from "./issue-work.js";
import type { DecompositionResult } from "../../domain/feature-planning/decomposition-result.js";

const REPO_LABELS = [
  "lore-managed",
  "user-story",
  "area:floor",
  "area:web-ui",
  "tech-debt",
];

const decomposition = (
  over: Partial<DecompositionResult> = {},
): DecompositionResult => ({
  stories: [
    {
      title: "Watch a run live",
      summary: "the author sees nodes advance",
      acceptance_criteria: ["the graph updates without a reload"],
      labels: ["area:web-ui"],
      tasks: [
        {
          id: "T001",
          description: "stream node events over SSE",
          depends_on: [],
          parallelizable: true,
          phase: 1,
          file_path: "apps/floor/src/transport/http/routes/agent-events.ts",
          labels: ["area:floor"],
        },
      ],
    },
  ],
  ...over,
});

describe("decideIssueWork", () => {
  it("files ONE story issue for the whole plan, titled after it and carrying every slice's labels", () => {
    const [slice] = decomposition().stories;
    const work = decideIssueWork(
      decomposition({
        stories: [
          slice,
          { ...slice, title: "Replay a run", labels: ["tech-debt"] },
        ],
      }),
      REPO_LABELS,
      { planTitle: "Live run view" },
    );

    expect(work.outcome === "proceed" && work.story).toEqual({
      title: "User story: Live run view",
      labels: ["area:web-ui", "tech-debt", "lore-managed", "user-story"],
    });
  });

  it("titles the story after its first slice when the line carries no plan title", () => {
    const work = decideIssueWork(decomposition(), REPO_LABELS);

    expect(work.outcome === "proceed" && work.story.title).toBe(
      "User story: Watch a run live",
    );
  });

  it("files every task as its own issue, titled by its id and title and labelled priority:medium so the backlog loop queues it", () => {
    const [slice] = decomposition().stories;
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...slice,
            tasks: [{ ...slice.tasks[0], title: "Stream node events" }],
          },
        ],
      }),
      REPO_LABELS,
    );

    expect(work.outcome === "proceed" && work.tasks).toMatchObject([
      {
        title: "T001: Stream node events",
        description: "stream node events over SSE",
        labels: ["area:floor", "lore-managed", "priority:medium"],
        storyIndex: 0,
      },
    ]);
  });

  it("titles a task with no title of its own by its description", () => {
    const work = decideIssueWork(decomposition(), REPO_LABELS);

    expect(work.outcome === "proceed" && work.tasks[0].title).toBe(
      "T001: stream node events over SSE",
    );
  });

  it("requests changes naming a label the repo does not have, since GitHub silently creates unknown labels instead of failing loudly", () => {
    const work = decideIssueWork(
      decomposition({
        stories: [{ ...decomposition().stories[0], labels: ["area:frontend"] }],
      }),
      REPO_LABELS,
    );

    expect(work).toEqual({
      outcome: "changes_requested",
      objection:
        'these labels do not exist in this repository: "area:frontend". Use only labels the repo already has.',
    });
  });

  it("names every unknown label at once, so one correction fixes them all", () => {
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...decomposition().stories[0],
            labels: ["area:frontend"],
            tasks: [
              {
                ...decomposition().stories[0].tasks[0],
                labels: ["area:backend"],
              },
            ],
          },
        ],
      }),
      REPO_LABELS,
    );

    expect(work.outcome === "changes_requested" && work.objection).toContain(
      '"area:backend", "area:frontend"',
    );
  });

  it("requests changes for a decomposition with no stories", () => {
    const work = decideIssueWork({ stories: [] }, REPO_LABELS);

    expect(work).toMatchObject({
      outcome: "changes_requested",
      objection: "the decomposition contains no user stories",
    });
  });

  it("requests changes for a story that breaks into no tasks, since nobody can start it", () => {
    const work = decideIssueWork(
      decomposition({
        stories: [{ ...decomposition().stories[0], tasks: [] }],
      }),
      REPO_LABELS,
    );

    expect(work.outcome === "changes_requested" && work.objection).toContain(
      "Watch a run live",
    );
  });

  it("proceeds with no labels at all rather than blocking the work, since lore-managed is the floor for a repo with no taxonomy", () => {
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...decomposition().stories[0],
            labels: undefined,
            tasks: [
              { ...decomposition().stories[0].tasks[0], labels: undefined },
            ],
          },
        ],
      }),
      [],
    );

    expect(
      work.outcome === "proceed" && {
        story: work.story.labels,
        task: work.tasks[0].labels,
      },
    ).toEqual({
      story: ["lore-managed", "user-story"],
      task: ["lore-managed", "priority:medium"],
    });
  });
  it("keeps the one priority label a decomposition chose itself, since two of them hold the ticket out of the backlog", () => {
    const [slice] = decomposition().stories;
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...slice,
            tasks: [{ ...slice.tasks[0], labels: ["priority:high"] }],
          },
        ],
      }),
      [...REPO_LABELS, "priority:high"],
    );

    expect(work.outcome === "proceed" && work.tasks[0].labels).toEqual([
      "priority:high",
      "lore-managed",
    ]);
  });

  it("files triage child issues with triage: needs-priority and no priority label, so a person queues them", () => {
    const [slice] = decomposition().stories;
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...slice,
            tasks: [{ ...slice.tasks[0], labels: ["priority:high"] }],
          },
        ],
      }),
      [...REPO_LABELS, "priority:high"],
      { queue: false },
    );

    expect(work.outcome === "proceed" && work.tasks[0].labels).toEqual([
      "lore-managed",
      "triage: needs-priority",
    ]);
  });

  it("keeps person-only triage work blocked even after someone adds a priority", () => {
    const original = decomposition();
    const [story] = original.stories;
    const task = {
      ...story.tasks[0],
      needs_person: "Apply Terraform in production",
    };
    const work = decideIssueWork(
      { stories: [{ ...story, tasks: [task] }] },
      REPO_LABELS,
      { queue: false },
    );

    expect(work.outcome === "proceed" && work.tasks[0].labels).toEqual([
      "area:floor",
      "lore-managed",
      "triage: needs-priority",
      "lore:blocked",
    ]);
  });

  it("files a task a person must do with lore:blocked beside priority:medium, so the loop skips it until the label is removed", () => {
    const [slice] = decomposition().stories;
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...slice,
            tasks: [
              { ...slice.tasks[0], needs_person: "Apply terraform from main." },
            ],
          },
        ],
      }),
      REPO_LABELS,
    );

    expect(work.outcome === "proceed" && work.tasks[0].labels).toEqual([
      "area:floor",
      "lore-managed",
      "priority:medium",
      "lore:blocked",
    ]);
  });

  it("requests changes for task T002 whose only acceptance is a product owner confirming the price field", () => {
    const [slice] = decomposition().stories;
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...slice,
            tasks: [
              ...slice.tasks,
              {
                id: "T002",
                description: "settle the price field",
                title: "Confirm the price field",
                depends_on: [],
                parallelizable: true,
                phase: 1,
                file_path: "specs/pricing/spec.md",
                acceptance_criteria: [
                  "A product owner confirms which price field is shown",
                ],
              },
            ],
          },
        ],
      }),
      REPO_LABELS,
    );

    expect(work).toEqual({
      outcome: "changes_requested",
      objection:
        'task T002 "Confirm the price field" has no acceptance but a person confirming ("A product owner confirms which price field is shown"): give it an outcome the loop can show done, decide it from the code, or list it under not_ticketed',
    });
  });

  it("files task T002 whose only acceptance is the server confirming the payment with a 200 response", () => {
    const [slice] = decomposition().stories;
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...slice,
            tasks: [
              ...slice.tasks,
              {
                id: "T002",
                description: "settle the price field",
                title: "Confirm the price field",
                depends_on: [],
                parallelizable: true,
                phase: 1,
                file_path: "specs/pricing/spec.md",
                acceptance_criteria: [
                  "The server confirms the payment with a 200 response",
                ],
              },
            ],
          },
        ],
      }),
      REPO_LABELS,
    );

    expect(work.outcome).toBe("proceed");
  });

  it("files task T002 whose acceptance is a product owner confirming the field and the page showing listPrice", () => {
    const [slice] = decomposition().stories;
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...slice,
            tasks: [
              ...slice.tasks,
              {
                id: "T002",
                description: "settle the price field",
                title: "Confirm the price field",
                depends_on: [],
                parallelizable: true,
                phase: 1,
                file_path: "specs/pricing/spec.md",
                acceptance_criteria: [
                  "A product owner confirms which price field is shown",
                  "The product page shows listPrice",
                ],
              },
            ],
          },
        ],
      }),
      REPO_LABELS,
    );

    expect(work.outcome).toBe("proceed");
  });

  it("files task T002 whose one criterion is a product owner confirming the field and GET /price returning 200", () => {
    const [slice] = decomposition().stories;
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...slice,
            tasks: [
              ...slice.tasks,
              {
                id: "T002",
                description: "settle the price field",
                title: "Confirm the price field",
                depends_on: [],
                parallelizable: true,
                phase: 1,
                file_path: "specs/pricing/spec.md",
                acceptance_criteria: [
                  "The product owner confirms the field and GET /price returns 200",
                ],
              },
            ],
          },
        ],
      }),
      REPO_LABELS,
    );

    expect(work.outcome).toBe("proceed");
  });

  it("files task T002 that has no acceptance criteria at all", () => {
    const [slice] = decomposition().stories;
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...slice,
            tasks: [
              ...slice.tasks,
              {
                id: "T002",
                description: "settle the price field",
                title: "Settle the price field",
                depends_on: [],
                parallelizable: true,
                phase: 1,
                file_path: "specs/pricing/spec.md",
              },
            ],
          },
        ],
      }),
      REPO_LABELS,
    );

    expect(work.outcome).toBe("proceed");
  });

  it("files task T002 whose only acceptance criterion is blank, since no person confirming is named", () => {
    const [slice] = decomposition().stories;
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...slice,
            tasks: [
              ...slice.tasks,
              {
                id: "T002",
                description: "settle the price field",
                title: "Settle the price field",
                acceptance_criteria: ["   "],
                depends_on: [],
                parallelizable: true,
                phase: 1,
                file_path: "specs/pricing/spec.md",
              },
            ],
          },
        ],
      }),
      REPO_LABELS,
    );

    expect(work.outcome).toBe("proceed");
  });

  it("names task T002 by its description settle the price field when it has no title", () => {
    const [slice] = decomposition().stories;
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...slice,
            tasks: [
              ...slice.tasks,
              {
                id: "T002",
                description: "settle the price field",
                depends_on: [],
                parallelizable: true,
                phase: 1,
                file_path: "specs/pricing/spec.md",
                acceptance_criteria: [
                  "A product owner confirms which price field is shown",
                ],
              },
            ],
          },
        ],
      }),
      REPO_LABELS,
    );

    expect(work).toEqual({
      outcome: "changes_requested",
      objection:
        'task T002 "settle the price field" has no acceptance but a person confirming ("A product owner confirms which price field is shown"): give it an outcome the loop can show done, decide it from the code, or list it under not_ticketed',
    });
  });

  it("files task T002 whose only criterion is the customer page showing approved orders", () => {
    const [slice] = decomposition().stories;
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...slice,
            tasks: [
              ...slice.tasks,
              {
                id: "T002",
                description: "settle the price field",
                title: "Settle the price field",
                depends_on: [],
                parallelizable: true,
                phase: 1,
                file_path: "specs/pricing/spec.md",
                acceptance_criteria: [
                  "The customer page shows approved orders",
                ],
              },
            ],
          },
        ],
      }),
      REPO_LABELS,
    );

    expect(work.outcome).toBe("proceed");
  });

  it("names the confirmation-only task before an invented label when a decomposition has both", () => {
    const [slice] = decomposition().stories;
    const work = decideIssueWork(
      decomposition({
        stories: [
          {
            ...slice,
            labels: ["area:invented"],
            tasks: [
              ...slice.tasks,
              {
                id: "T002",
                description: "settle the price field",
                title: "Settle the price field",
                depends_on: [],
                parallelizable: true,
                phase: 1,
                file_path: "specs/pricing/spec.md",
                acceptance_criteria: [
                  "A product owner confirms which price field is shown",
                ],
              },
            ],
          },
        ],
      }),
      REPO_LABELS,
    );

    expect(work).toMatchObject({ outcome: "changes_requested" });
    expect(work.outcome === "changes_requested" && work.objection).toMatch(
      /^task T002 /,
    );
  });
});
