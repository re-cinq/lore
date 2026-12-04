import type { JsonValue } from "../../domain/json-value.js";
import { describe, it, expect } from "vitest";
import { InMemoryAssemblyRuns } from "../../outbound/project/assembly-runs/assembly-runs-memory.js";
import { InMemoryDigestPosts } from "../../outbound/project/digest-posts/digest-posts-memory.js";
import { encodeDigestRepos } from "./codec.js";
import { APPENDIX_MARKER, INTRO_MARKER } from "./render.js";
import { openIssue } from "./fixtures.js";
import {
  collectDraft,
  digestDraftOf,
  type RepoCollector,
} from "./serve-draft.js";
import { digestRunOf } from "./digest-run.js";

const runs = () => new InMemoryAssemblyRuns();
const digestArgs = (repos: string[]) => ({
  channel: "C1",
  week_key: "2026-W39",
  digest_date: "2026-09-25",
  digest_repos: encodeDigestRepos(
    repos.map((repo) => ({
      repo,
      since: "2026-09-24T07:00:00Z",
      sections: ["implemented", "roadmap", "summary"],
      group_by: "person",
    })),
  ),
});

const collectOne: RepoCollector = async (entry) => ({
  merged: [
    {
      repo: entry.repo,
      number: 1,
      title: `Merged in ${entry.repo}`,
      branch: "b",
      state: "merged",
      labels: [],
      url: `https://gh/${entry.repo}/pr/1`,
      author: "alice",
    },
  ],
  closed: [],
  open: [],
  openPrs: [],
});

function deps(
  assemblyRuns: InMemoryAssemblyRuns,
  collect: RepoCollector,
  namesFor: (
    repo: string,
    logins: string[],
  ) => Promise<Record<string, string>> = async () => ({}),
) {
  const posts = new InMemoryDigestPosts();

  return {
    runById: (id: string) => assemblyRuns.getById(id),
    mergeArgs: (id: string, patch: Record<string, JsonValue>) =>
      assemblyRuns.mergeArgs(id, patch),
    recentTexts: (channel: string, limit: number) =>
      posts.recentTexts(channel, limit),
    collect,
    namesFor,
  };
}

describe("digestDraftOf", () => {
  it("collects every repo into one draft and stores it on the run on the first download", async () => {
    const assemblyRuns = runs();
    const id = await assemblyRuns.start({
      blueprintName: "daily-digest",
      repo: "re-cinq/lore",
      args: digestArgs(["re-cinq/lore", "re-cinq/otto"]),
    });

    const draft = await digestDraftOf(id, deps(assemblyRuns, collectOne));

    expect(draft).toContain("Merged in re-cinq/lore");
    expect(draft).toContain("Merged in re-cinq/otto");
    expect((await assemblyRuns.getById(id))?.args.digest_draft).toBe(draft);
  });

  it("serves the stored draft unchanged on a retry without reading GitHub again", async () => {
    const assemblyRuns = runs();
    const id = await assemblyRuns.start({
      blueprintName: "daily-digest",
      repo: "re-cinq/lore",
      args: { ...digestArgs(["re-cinq/lore"]), digest_draft: "the draft" },
    });
    const refusing: RepoCollector = async () => {
      throw new Error("must not read GitHub twice");
    };

    expect(await digestDraftOf(id, deps(assemblyRuns, refusing))).toBe(
      "the draft",
    );
  });

  it("renders a failed repo read as its own line", async () => {
    const assemblyRuns = runs();
    const id = await assemblyRuns.start({
      blueprintName: "daily-digest",
      repo: "re-cinq/lore",
      args: digestArgs(["re-cinq/lore"]),
    });
    const failing: RepoCollector = async () => {
      throw new Error("GitHub 502");
    };

    expect(await digestDraftOf(id, deps(assemblyRuns, failing))).toContain(
      "_could not read re-cinq/lore: GitHub 502_",
    );
  });

  it("shows each person under their Slack name when one is known", async () => {
    const assemblyRuns = runs();
    const id = await assemblyRuns.start({
      blueprintName: "daily-digest",
      repo: "re-cinq/lore",
      args: digestArgs(["re-cinq/lore"]),
    });

    const draft = await digestDraftOf(
      id,
      deps(
        assemblyRuns,
        collectOne,
        async (): Promise<Record<string, string>> => ({ alice: "Alice Smith" }),
      ),
    );

    expect(draft).toContain("*Alice Smith*");
  });

  it("keeps GitHub logins when the name lookup fails", async () => {
    const assemblyRuns = runs();
    const id = await assemblyRuns.start({
      blueprintName: "daily-digest",
      repo: "re-cinq/lore",
      args: digestArgs(["re-cinq/lore"]),
    });

    const draft = await digestDraftOf(
      id,
      deps(assemblyRuns, collectOne, async () => {
        throw new Error("slack users.lookupByEmail: missing_scope");
      }),
    );

    expect(draft).toContain("*alice*");
  });

  it("names the voice in the appendix when the run has one", async () => {
    const assemblyRuns = runs();
    const id = await assemblyRuns.start({
      blueprintName: "daily-digest",
      repo: "re-cinq/lore",
      args: {
        ...digestArgs(["re-cinq/lore"]),
        voice: "Michael Scott from The Office",
      },
    });

    expect(await digestDraftOf(id, deps(assemblyRuns, collectOne))).toContain(
      "Voice: Michael Scott from The Office",
    );
  });

  it("writes alice once with the PRs she merged in both repos", async () => {
    const assemblyRuns = runs();
    const id = await assemblyRuns.start({
      blueprintName: "daily-digest",
      repo: "re-cinq/lore",
      args: digestArgs(["re-cinq/lore", "re-cinq/otto"]),
    });

    const draft =
      (await digestDraftOf(id, deps(assemblyRuns, collectOne))) ?? "";

    expect(
      draft.split("\n\n").filter((block) => block.startsWith("*alice*")),
    ).toEqual([
      "*alice*\n• did: <https://gh/re-cinq/lore/pr/1|Merged in re-cinq/lore> (#1), <https://gh/re-cinq/otto/pr/1|Merged in re-cinq/otto> (#1)",
    ]);
  });

  it("leaves out the next list of a repo that did not enable the roadmap", async () => {
    const assemblyRuns = runs();
    const id = await assemblyRuns.start({
      blueprintName: "daily-digest",
      repo: "re-cinq/lore",
      args: {
        ...digestArgs([]),
        digest_repos: encodeDigestRepos([
          {
            repo: "re-cinq/lore",
            since: "2026-09-24T07:00:00Z",
            sections: ["implemented"],
          },
        ]),
      },
    });
    const withOpenWork: RepoCollector = async (entry) => ({
      ...(await collectOne(entry)),
      open: [openIssue({ assignees: ["alice"] })],
    });

    expect(
      await digestDraftOf(id, deps(assemblyRuns, withOpenWork)),
    ).not.toContain("next:");
  });

  it("returns null for a run that is not a digest run", async () => {
    const assemblyRuns = runs();
    const id = await assemblyRuns.start({
      blueprintName: "code-review",
      repo: "re-cinq/lore",
      args: { pr_number: 1 },
    });

    expect(await digestDraftOf(id, deps(assemblyRuns, collectOne))).toBe(null);
  });

  it("puts the intro marker and the appendix around the people lines", async () => {
    const assemblyRuns = runs();
    const id = await assemblyRuns.start({
      blueprintName: "daily-digest",
      repo: "re-cinq/lore",
      args: digestArgs(["re-cinq/lore"]),
    });

    const draft =
      (await digestDraftOf(id, deps(assemblyRuns, collectOne))) ?? "";

    expect(draft.indexOf(INTRO_MARKER)).toBeLessThan(draft.indexOf("*alice*"));
    expect(draft.indexOf("*alice*")).toBeLessThan(
      draft.indexOf(APPENDIX_MARKER),
    );
  });

  it("links re-cinq/lore and re-cinq/otto's Changelog tabs when the UI address is known, and nothing without it", async () => {
    const assemblyRuns = runs();
    const id = await assemblyRuns.start({
      blueprintName: "daily-digest",
      repo: "re-cinq/lore",
      args: digestArgs(["re-cinq/lore", "re-cinq/otto"]),
    });
    const withUi = await collectDraftOf(
      id,
      assemblyRuns,
      "https://lore.example",
    );
    const withoutUi = await collectDraftOf(id, assemblyRuns, undefined);

    expect({
      withUi: withUi.includes(
        "Full list: <https://lore.example/repos/re-cinq/lore/changelog|lore> · <https://lore.example/repos/re-cinq/otto/changelog|otto>",
      ),
      withoutUi: withoutUi.includes("Full list"),
    }).toEqual({ withUi: true, withoutUi: false });
  });
});

async function collectDraftOf(
  id: string,
  assemblyRuns: InMemoryAssemblyRuns,
  uiUrl: string | undefined,
): Promise<string> {
  const run = await assemblyRuns.getById(id);

  return collectDraft(digestRunOf(run!)!, {
    ...deps(assemblyRuns, collectOne),
    uiUrl,
  });
}
