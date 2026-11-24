import { describe, expect, it } from "vitest";
import type { Project } from "../../outbound/project/index.js";
import type { PullRef } from "../../outbound/project/pulls/pull-requests-port.js";
import { openTicketPrIssues } from "./ticket-holder.js";

const pull = (number: number, branch: string): PullRef => ({
  repo: "acme/widgets",
  number,
  title: `PR ${number}`,
  branch,
  state: "open",
  labels: [],
  url: `https://gh/acme/widgets/pull/${number}`,
  draft: false,
  headRepo: "acme/widgets",
});

function projectWith(list: () => Promise<PullRef[]>): Pick<Project, "pulls"> {
  let calls = 0;

  return {
    pulls: {
      list: async () => {
        calls++;

        return list();
      },
      get calls() {
        return calls;
      },
    },
  } as unknown as Pick<Project, "pulls">;
}

describe("openTicketPrIssues", () => {
  it("answers tickets 7 and 9 for a draft and a ready pull request on their ticket branches, leaving out a feature branch, with one list read", async () => {
    const project = projectWith(async () => [
      { ...pull(70, "lore/implementation-loop/issue-7"), draft: true },
      pull(71, "feat/faster-build"),
      pull(90, "lore/implementation-loop/issue-9"),
    ]);

    expect(await openTicketPrIssues(project, "acme/widgets")).toEqual([7, 9]);
    expect((project.pulls as unknown as { calls: number }).calls).toBe(1);
  });

  it("throws when GitHub cannot list the open pull requests", async () => {
    const project = projectWith(async () => {
      throw new Error("GitHub 502");
    });

    await expect(openTicketPrIssues(project, "acme/widgets")).rejects.toThrow(
      "GitHub 502",
    );
  });

  it("leaves out pull request 80 from the fork someone/widgets whose branch is named lore/implementation-loop/issue-8", async () => {
    const project = projectWith(async () => [
      {
        ...pull(80, "lore/implementation-loop/issue-8"),
        headRepo: "someone/widgets",
      },
      pull(90, "lore/implementation-loop/issue-9"),
    ]);

    expect(await openTicketPrIssues(project, "Acme/Widgets")).toEqual([9]);
  });
});
