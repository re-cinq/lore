import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toolHandlers } from "../shared/tool-test-helpers.js";
import { registerPlanCreateTool } from "./plan-create.js";

const fetchMock = vi.fn();
const planCreate = toolHandlers(registerPlanCreateTool, "agent")[
  "lore_plan_create"
];
const ID = "b4b2026f-1111-2222-3333-444455556666";
const API = "https://lore-api.example.com";
const DESCRIPTION =
  "Checkout takes six seconds.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```";
const IDEA = {
  repo: "Acme/Shop",
  title: "Faster checkout",
  description: DESCRIPTION,
  type: "feature",
};
const ONBOARDED = {
  ok: true,
  json: async () => ({ repos: [{ full_name: "acme/shop" }], total: 1 }),
};
const CREATED = { ok: true, json: async () => ({ meta: { id: ID } }) };
const DONE = { ok: true, json: async () => ({ ok: true }) };
const REFUSED = {
  ok: false,
  status: 409,
  text: async () => "conflict",
  json: async () => ({}),
};

describe("lore_plan_create", () => {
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

  it("creates the plan as the signed-in person under the name Lore holds for the repository, writes the description whole into its intent, links the story, and answers the new id", async () => {
    answering(ONBOARDED, CREATED, DONE, DONE);

    const result = await planCreate({ ...IDEA, story_issue: 12 });

    expect({ writes: writes(), text: result.content[0].text }).toEqual({
      writes: [
        [
          `${API}/api/plans`,
          {
            repo: "acme/shop",
            title: IDEA.title,
            type: "feature",
            createdBy: "@me",
          },
        ],
        [
          `${API}/api/plans/${ID}/agent-edits`,
          {
            actor: "@me",
            ops: [
              {
                op: "set-section-text",
                slot: "intent",
                paragraphs: [DESCRIPTION],
              },
            ],
          },
        ],
        [`${API}/api/plans/${ID}/story`, { issueNumber: 12, setBy: "@me" }],
      ],
      text: `Created plan ${ID} in acme/shop as a draft, with the description in its intent. Read it with lore_plan_read.`,
    });
  });

  it("links no story when none is named, and starts no planning run", async () => {
    answering(ONBOARDED, CREATED, DONE);

    await planCreate(IDEA);

    expect(writes().map(([url]) => url)).toEqual([
      `${API}/api/plans`,
      `${API}/api/plans/${ID}/agent-edits`,
    ]);
  });

  it("names the plan it made and everything that did not arrive when the intent is refused, the unlinked story too, so the plan is not made twice", async () => {
    answering(ONBOARDED, CREATED);
    fetchMock.mockResolvedValue(REFUSED);

    const result = await planCreate({ ...IDEA, story_issue: 12 });

    expect(result.content[0].text).toMatch(
      new RegExp(
        `^Created plan ${ID} in acme/shop, but its intent was not written \\(.*\\), and its user story #12 is not linked\\. .*do not create it again\\.$`,
      ),
    );
  });

  it("names the plan it made, with its intent written, and the story that was not linked when only the story is refused", async () => {
    answering(ONBOARDED, CREATED, DONE);
    fetchMock.mockResolvedValue(REFUSED);

    const result = await planCreate({ ...IDEA, story_issue: 12 });

    expect({
      writes: writes().map(([url]) => url),
      text: result.content[0].text,
    }).toEqual({
      writes: [
        `${API}/api/plans`,
        `${API}/api/plans/${ID}/agent-edits`,
        `${API}/api/plans/${ID}/story`,
      ],
      text: expect.stringMatching(
        new RegExp(
          `^Created plan ${ID} in acme/shop, but its user story #12 was not linked \\(.*\\)\\. .*do not create it again\\.$`,
        ),
      ),
    });
  });

  it("makes nothing and says why when lore-api refuses the new plan", async () => {
    answering(ONBOARDED);
    fetchMock.mockResolvedValue(REFUSED);

    const result = await planCreate(IDEA);

    expect({
      writes: writes().length,
      created: result.content[0].text.includes("Created plan"),
    }).toEqual({ writes: 1, created: false });
  });

  it("asks for the new plan once when no answer comes, and sends the person to the list before another try", async () => {
    answering(ONBOARDED);
    fetchMock.mockRejectedValue(new Error("socket hang up"));

    const result = await planCreate(IDEA);

    expect({
      writes: writes().map(([url]) => url),
      text: result.content[0].text,
    }).toEqual({
      writes: [`${API}/api/plans`],
      text: expect.stringMatching(
        /^Lore did not answer whether the plan "Faster checkout" was created .*Check lore_plan_list for acme\/shop before creating it again\.$/,
      ),
    });
  });

  it("makes no plan in a repository Lore has not onboarded", async () => {
    answering(ONBOARDED);

    const result = await planCreate({ ...IDEA, repo: "acme/other" });

    expect({ writes: writes().length, text: result.content[0].text }).toEqual({
      writes: 0,
      text: expect.stringContaining("acme/other is not onboarded into Lore"),
    });
  });
});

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
