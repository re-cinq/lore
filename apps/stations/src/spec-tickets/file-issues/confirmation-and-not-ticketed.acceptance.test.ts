import { describe, expect, it } from "vitest";
import type { Tools } from "@re-cinq/floor-station";
import {
  specTicketsIssuesHandle,
  type SpecTicketsIssuesDeps,
} from "./station.js";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";

const LABELS = ["area:web-ui", "area:floor", "lore-managed", "user-story"];

describe("spec-tickets file-issues confirmation refusal and Not ticketed section", () => {
  it("refuses to file a task whose only acceptance criterion is a confirmation", async () => {
    const repository = fakeRepository(LABELS);
    const decomposition = JSON.stringify({
      stories: [
        {
          title: "Price field",
          summary: "Expose the price field.",
          acceptance_criteria: ["The price field is exposed."],
          labels: ["area:web-ui"],
          tasks: [
            {
              id: "T001",
              description: "Have a product owner confirm the price field.",
              title: "Confirm the price field",
              context: "The spec asks a product owner to confirm.",
              acceptance_criteria: ["A product owner confirms the price field"],
              depends_on: [],
              parallelizable: true,
              phase: 1,
              labels: ["area:floor"],
            },
          ],
        },
      ],
    });

    const report = await handleFor(repository.project)(
      verifiedBrief(),
      toolsFor(decomposition),
    );

    expect({
      outcome: report.outcome,
      filed: repository.filed,
      hasError: Boolean(report.error),
    }).toEqual({
      outcome: "changes_requested",
      filed: [],
      hasError: true,
    });
  });

  it("files the Not ticketed list once on the story issue", async () => {
    const repository = fakeRepository(LABELS);
    const decomposition = JSON.stringify({
      not_ticketed: [
        {
          line: 4,
          text: "PRD template rule: every section includes an owner table",
          reason: "rule of the PRD template",
        },
        {
          line: 9,
          text: "The team agrees who owns the endpoint",
          reason: "process statement",
        },
      ],
      stories: [
        {
          title: "Price field",
          summary: "Expose the price field.",
          acceptance_criteria: ["The price field is exposed."],
          labels: ["area:web-ui"],
          tasks: [
            {
              id: "T001",
              description: "Return unitPriceCents from PriceModel.",
              title: "Return unitPriceCents from PriceModel",
              context:
                "Assumed: unitPriceCents from src/models/price.ts PriceModel.",
              acceptance_criteria: [
                "GET /api/prices returns unitPriceCents from PriceModel",
              ],
              depends_on: [],
              parallelizable: true,
              phase: 1,
              labels: ["area:floor"],
            },
          ],
        },
      ],
    });

    const report = await handleFor(repository.project)(
      verifiedBrief(),
      toolsFor(decomposition),
    );
    const storyIssue = repository.filed.find((issue) =>
      issue.labels.includes("user-story"),
    );

    expect({
      outcome: report.outcome,
      headingCount: storyIssue?.body.match(/Not ticketed/g)?.length ?? 0,
      listsTemplateRule: Boolean(
        storyIssue?.body.includes(
          "PRD template rule: every section includes an owner table",
        ),
      ),
      listsOwnerStatement: Boolean(
        storyIssue?.body.includes("The team agrees who owns the endpoint"),
      ),
    }).toEqual({
      outcome: "success",
      headingCount: 1,
      listsTemplateRule: true,
      listsOwnerStatement: true,
    });
  });

  it("refuses a confirmation-only task on the raw decomposition path too", async () => {
    const repository = fakeRepository(LABELS);

    const report = await handleFor(repository.project)(
      rawBrief(),
      toolsFor(confirmationOnly("A product owner confirms the price field")),
    );

    expect({ outcome: report.outcome, filed: repository.filed }).toEqual({
      outcome: "changes_requested",
      filed: [],
    });
  });

  it("writes nothing to issues filed on an earlier run when it refuses a confirmation-only task", async () => {
    const repository = fakeRepository(LABELS);
    const writes: string[] = [];
    const issues = (repository.project as unknown as { issues: Issues }).issues;

    repository.filed.push({
      number: 99,
      title: "Price field",
      body: "Filed on an earlier run.",
      labels: ["user-story"],
      state: "open",
    });

    for (const name of [
      "create",
      "update",
      "comment",
      "updateComment",
      "close",
      "addSubIssue",
    ] as const) {
      const write = issues[name];

      issues[name] = (...args: unknown[]) => {
        writes.push(name);

        return write(...args);
      };
    }

    const report = await handleFor(repository.project)(
      verifiedBrief(),
      toolsFor(confirmationOnly("A product owner confirms the price field")),
    );

    expect({ outcome: report.outcome, writes }).toEqual({
      outcome: "changes_requested",
      writes: [],
    });
  });

  it("refuses a confirmation-only task padded with a blank criterion", async () => {
    const repository = fakeRepository(LABELS);
    const padded = JSON.parse(
      confirmationOnly("A product owner confirms the price field"),
    ) as {
      stories: { tasks: { acceptance_criteria: string[] }[] }[];
    };

    padded.stories[0].tasks[0].acceptance_criteria.push("   ");

    const report = await handleFor(repository.project)(
      verifiedBrief(),
      toolsFor(JSON.stringify(padded)),
    );

    expect({ outcome: report.outcome, filed: repository.filed }).toEqual({
      outcome: "changes_requested",
      filed: [],
    });
  });

  it("never files a story body GitHub would refuse when the Not ticketed list is oversized", async () => {
    const repository = fakeRepository(LABELS);
    const decomposition = JSON.parse(
      confirmationOnly("GET /api/prices returns unitPriceCents"),
    ) as Record<string, unknown>;

    decomposition.not_ticketed = Array.from({ length: 100 }, (_, i) => ({
      line: i + 1,
      text: `Template rule ${i}: ${"x".repeat(1_000)}`,
      reason: "template rule",
    }));

    await handleFor(repository.project)(
      verifiedBrief(),
      toolsFor(JSON.stringify(decomposition)),
    );

    expect(
      repository.filed
        .filter((issue) => issue.body.length > 65_536)
        .map((issue) => ({ title: issue.title, length: issue.body.length })),
    ).toEqual([]);
  });

  it("keeps the leading Not ticketed entries and notes how many were cut when the list is oversized", async () => {
    const repository = fakeRepository(LABELS);
    const decomposition = JSON.parse(
      confirmationOnly("GET /api/prices returns unitPriceCents"),
    ) as Record<string, unknown>;

    decomposition.not_ticketed = Array.from({ length: 100 }, (_, i) => ({
      line: i + 1,
      text: `Template rule ${i}: ${"x".repeat(1_000)}`,
      reason: "template rule",
    }));

    await handleFor(repository.project)(
      verifiedBrief(),
      toolsFor(JSON.stringify(decomposition)),
    );
    const storyIssue = repository.filed.find((issue) =>
      issue.labels.includes("user-story"),
    );

    expect({
      hasHeading: Boolean(storyIssue?.body.includes("## Not ticketed")),
      keepsFirstEntry: Boolean(storyIssue?.body.includes("Template rule 0:")),
      dropsLastEntry: !storyIssue?.body.includes("Template rule 99:"),
      hasCutNote:
        /^- \*…and [1-9]\d* more, cut to fit GitHub's limit\.\*$/m.test(
          storyIssue?.body ?? "",
        ),
    }).toEqual({
      hasHeading: true,
      keepsFirstEntry: true,
      dropsLastEntry: true,
      hasCutNote: true,
    });
  });

  it("refuses a confirmation-only task whose person is named in more than three words", async () => {
    const repository = fakeRepository(LABELS);

    const report = await handleFor(repository.project)(
      verifiedBrief(),
      toolsFor(
        confirmationOnly(
          "The product owner has reviewed and approved the price field",
        ),
      ),
    );

    expect({ outcome: report.outcome, filed: repository.filed }).toEqual({
      outcome: "changes_requested",
      filed: [],
    });
  });

  it("refuses a confirmation-only task in the deduped decomposition even when the verified one is clean", async () => {
    const repository = fakeRepository(LABELS);
    const artifacts: Record<string, string> = {
      deduped_decomposition: confirmationOnly(
        "A product owner confirms the price field",
      ),
      verified_decomposition: confirmationOnly(
        "GET /api/prices returns unitPriceCents",
      ),
    };
    const tools: Tools = {
      ...toolsFor(""),
      read: (name: string) => Promise.resolve(Buffer.from(artifacts[name])),
    };

    const report = await handleFor(repository.project)(
      {
        ...verifiedBrief(),
        needs: {
          ...verifiedBrief().needs,
          deduped_decomposition: "deduped",
        },
      },
      tools,
    );

    expect({ outcome: report.outcome, filed: repository.filed }).toEqual({
      outcome: "changes_requested",
      filed: [],
    });
  });
});

type Issues = Record<string, (...args: unknown[]) => Promise<unknown>>;

function confirmationOnly(criterion: string): string {
  return JSON.stringify({
    stories: [
      {
        title: "Price field",
        summary: "Expose the price field.",
        acceptance_criteria: ["The price field is exposed."],
        labels: ["area:web-ui"],
        tasks: [
          {
            id: "T001",
            description: "Have a product owner confirm the price field.",
            title: "Confirm the price field",
            context: "The spec asks a product owner to confirm.",
            acceptance_criteria: [criterion],
            depends_on: [],
            parallelizable: true,
            phase: 1,
            labels: ["area:floor"],
          },
        ],
      },
    ],
  });
}

function rawBrief() {
  return {
    visitId: "visit-issues",
    ...runCoordinates,
    iteration: 1,
    needs: {
      target: "https://github.com/re-cinq/lore@main",
      spec_path: "specs/price/spec.md",
      decomposition: "raw",
    },
  };
}

function verifiedBrief() {
  return {
    visitId: "visit-issues",
    ...runCoordinates,
    iteration: 1,
    needs: {
      target: "https://github.com/re-cinq/lore@main",
      spec_path: "specs/price/spec.md",
      verified_decomposition: "verified",
    },
  };
}

function toolsFor(decomposition: string): Tools {
  return {
    read: () => Promise.resolve(Buffer.from(decomposition)),
    produce: () => Promise.resolve(),
    modelCall: () => Promise.resolve(),
    start: () => Promise.reject(new Error("unexpected start")),
    signal: new AbortController().signal,
  };
}

interface Filed {
  number: number;
  title: string;
  body: string;
  labels: string[];
  state: "open" | "closed";
}

function fakeRepository(labels: string[]) {
  const filed: Filed[] = [];

  return {
    filed,
    project: {
      repo: { read: async () => null, tree: async () => [] },
      issues: {
        listLabels: async () => labels,
        list: async () => filed,
        create: async (
          title: string,
          body: string,
          issueLabels: string[] = [],
        ) => {
          const number = 100 + filed.length;

          filed.push({
            number,
            title,
            body,
            labels: issueLabels,
            state: "open",
          });

          return {
            number,
            url: `https://github.com/re-cinq/lore/issues/${number}`,
          };
        },
        addSubIssue: async () => undefined,
        update: async () => undefined,
        comment: async () => undefined,
        listComments: async () => [],
        updateComment: async () => undefined,
        close: async () => undefined,
      },
    } as never,
  };
}

function handleFor(
  project: ReturnType<typeof fakeRepository>["project"],
  overrides: Partial<SpecTicketsIssuesDeps> = {},
) {
  return specTicketsIssuesHandle({
    runOf: () => Promise.resolve("run-1"),
    project: () => Promise.resolve(project),
    savePlanStory: () => Promise.resolve(),
    ...overrides,
  });
}
