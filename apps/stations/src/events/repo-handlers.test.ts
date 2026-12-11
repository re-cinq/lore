import { describe, expect, it } from "vitest";
import { mapGitHubEvent } from "@re-cinq/lore-shared/project/events/github-map.js";
import { awaitingTriage } from "../work/issue-triage-tick/issue-triage-tick.js";
import {
  REPO_EVENTS,
  repoEventHandlers,
  type RepoEventDeps,
} from "./repo-handlers.js";

interface TriageRepoEventDeps extends RepoEventDeps {
  startIssueTriage(
    repo: string,
    issueNumber: number,
    issueUrl: string,
  ): Promise<string>;
  findParkedTriageVisit(
    repo: string,
    issueNumber: number,
  ): Promise<string | null>;
  reportTriageGate(visitId: string): Promise<void>;
}

function triageScene(over: Partial<TriageRepoEventDeps> = {}) {
  const started: Array<{
    repo: string;
    issueNumber: number;
    issueUrl: string;
  }> = [];
  const reported: string[] = [];
  const callOrder: string[] = [];

  const deps: TriageRepoEventDeps = {
    issueLabels: () =>
      Promise.resolve({
        addLabel: () => Promise.resolve(),
        removeLabel: () => Promise.resolve(),
      }),
    labelDispatch: () =>
      Promise.resolve({
        rawSettings: () => Promise.resolve({}),
        activeTaskByIssue: () => {
          callOrder.push("activeTaskByIssue");

          return Promise.resolve(null);
        },
        openPrForBranch: () => Promise.resolve(null),
        addLabel: () => Promise.resolve(),
        comment: () => Promise.resolve(),
      }),
    renameRepo: () => Promise.resolve("renamed"),
    relocateChunks: () => Promise.resolve("moved 0 of 0"),
    mirrorCommits: () => Promise.resolve("0 commits"),
    mirrorTracker: () => Promise.resolve("0 entries"),
    mirrorReleases: () => Promise.resolve("0 tags"),
    triageEnabled: async () => true,
    startIssueTriage: (repo, issueNumber, issueUrl) => {
      callOrder.push("startIssueTriage");
      started.push({ repo, issueNumber, issueUrl });

      return Promise.resolve("run-1");
    },
    findParkedTriageVisit: () => {
      callOrder.push("findParkedTriageVisit");

      return Promise.resolve(null);
    },
    reportTriageGate: (visitId) => {
      callOrder.push("reportTriageGate");
      reported.push(visitId);

      return Promise.resolve();
    },
    ...over,
  };
  const handlers = repoEventHandlers(deps as RepoEventDeps);
  const fire = (eventName: string, params: Record<string, unknown>) =>
    handlers.get(eventName)!(params);

  return { fire, started, reported, callOrder };
}

function scene() {
  const steps: string[] = [];
  const deps: RepoEventDeps = {
    labelDispatch: () =>
      Promise.resolve({
        rawSettings: () =>
          Promise.resolve({ implementation_loop: { enabled: true } }),
        activeTaskByIssue: () => Promise.resolve(null),
        openPrForBranch: () => Promise.resolve(null),
        addLabel: (issueNumber, label) => {
          steps.push(`label #${issueNumber} ${label}`);

          return Promise.resolve();
        },
        comment: (issueNumber) => {
          steps.push(`comment #${issueNumber}`);

          return Promise.resolve();
        },
      }),
    renameRepo: (from, to) => {
      steps.push(`rename ${from} to ${to}`);

      return Promise.resolve("renamed");
    },
    relocateChunks: (repo) => {
      steps.push(`relocate ${repo}`);

      return Promise.resolve("moved 5 of 7");
    },
    mirrorCommits: (repo, branch) => {
      steps.push(`mirror commits ${repo} ${branch}`);

      return Promise.resolve("2 commits");
    },
    mirrorTracker: (repo) => {
      steps.push(`mirror tracker ${repo}`);

      return Promise.resolve("1 entry");
    },
    issueLabels: () =>
      Promise.resolve({
        addLabel: (issueNumber, label) => {
          steps.push(`label #${issueNumber} ${label}`);

          return Promise.resolve();
        },
        removeLabel: (issueNumber, label) => {
          steps.push(`unlabel #${issueNumber} ${label}`);

          return Promise.resolve();
        },
      }),
    mirrorReleases: (repo) => {
      steps.push(`mirror releases ${repo}`);

      return Promise.resolve("1 tag");
    },
    triageEnabled: async () => true,
    startIssueTriage: () => Promise.resolve("run-1"),
    findParkedTriageVisit: () => Promise.resolve(null),
    reportTriageGate: () => Promise.resolve(),
  };
  const handlers = repoEventHandlers(deps);
  const fire = (eventName: string, params: Record<string, unknown>) =>
    handlers.get(eventName)!(params);

  return { fire, steps, handlers };
}

describe("repoEventHandlers", () => {
  it("answers exactly the label, rename, push, tracker-changed, release-changed and team-changed events", () => {
    expect([...scene().handlers.keys()].sort()).toEqual(
      [...REPO_EVENTS].sort(),
    );
  });

  it("has lore-api mirror acme/widgets' commits on a push to main, and posts nothing for a push that names no branch", async () => {
    const { fire, steps } = scene();

    await fire("github.push", { repo: "acme/widgets", branch: "main" });
    await fire("github.push", { repo: "acme/widgets" });

    expect(steps).toEqual(["mirror commits acme/widgets main"]);
  });

  it("has lore-api mirror acme/widgets' issues and pull requests when one changed, and posts nothing for an event that names no repo", async () => {
    const { fire, steps } = scene();

    await fire("github.tracker.changed", { repo: "acme/widgets" });
    await fire("github.tracker.changed", {});

    expect(steps).toEqual(["mirror tracker acme/widgets"]);
  });

  it("has lore-api mirror acme/widgets' tags and releases when one was published, and posts nothing for an event that names no repo", async () => {
    const { fire, steps } = scene();

    await fire("github.release.changed", { repo: "acme/widgets" });
    await fire("github.release.changed", {});

    expect(steps).toEqual(["mirror releases acme/widgets"]);
  });

  it("queues issue 7 of acme/widgets in the loop's backlog when it is labelled lore", async () => {
    const { fire, steps } = scene();

    await fire("github.issues.labeled", {
      repo: "acme/widgets",
      label: "lore",
      issue: { number: 7, labels: ["lore"] },
    });

    expect(steps).toEqual(["label #7 priority:medium", "comment #7"]);
  });

  it("renames the repository row from acme/gadgets to acme/widgets", async () => {
    const { fire, steps } = scene();

    await fire("github.repository.renamed", {
      from: "acme/gadgets",
      to: "acme/widgets",
    });

    expect(steps).toEqual(["rename acme/gadgets to acme/widgets"]);
  });

  it("claims no github.pull_request.closed, since a closed pull request's branch left nothing in the graph", () => {
    expect({
      claimed: REPO_EVENTS.includes("github.pull_request.closed"),
      handled: scene().handlers.has("github.pull_request.closed"),
    }).toEqual({ claimed: false, handled: false });
  });

  it("relocates acme/widgets's context when its team changes", async () => {
    const { fire, steps } = scene();

    await fire("internal.repo.team_changed", { repo: "acme/widgets" });

    expect(steps).toEqual(["relocate acme/widgets"]);
  });
});

describe("repoEventHandlers — issue-triage label dispatch (T006)", () => {
  it("lore:triage label starts an issue-triage floor run with repo, issue_number, and issue_url args", async () => {
    const { fire, started } = triageScene();

    await fire("github.issues.labeled", {
      repo: "acme/widgets",
      label: "lore:triage",
      issue: {
        number: 7,
        html_url: "https://github.com/acme/widgets/issues/7",
        labels: ["lore:triage"],
      },
    });

    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ repo: "acme/widgets", issueNumber: 7 });
  });

  it("triage: needs-triage label also starts an issue-triage floor run", async () => {
    const { fire, started } = triageScene();

    await fire("github.issues.labeled", {
      repo: "acme/widgets",
      label: "triage: needs-triage",
      issue: {
        number: 42,
        html_url: "https://github.com/acme/widgets/issues/42",
        labels: ["triage: needs-triage"],
      },
    });

    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ issueNumber: 42 });
  });

  it("triage: needs-triage on a repo whose triage loop is switched off starts nothing", async () => {
    const { fire, started } = triageScene({
      triageEnabled: async () => false,
    });

    await fire("github.issues.labeled", {
      repo: "acme/widgets",
      label: "triage: needs-triage",
      issue: { number: 42, labels: ["triage: needs-triage"] },
    });

    expect(started).toEqual([]);
  });

  it("lore:implementation on a parked triage run reports to the human-gate visit before activeTaskByIssue fires", async () => {
    const callOrder: string[] = [];
    const reported: string[] = [];
    const { fire } = triageScene({
      findParkedTriageVisit: () => {
        callOrder.push("findParkedTriageVisit");

        return Promise.resolve("visit-abc");
      },
      reportTriageGate: (visitId) => {
        callOrder.push("reportTriageGate");
        reported.push(visitId);

        return Promise.resolve();
      },
      labelDispatch: () =>
        Promise.resolve({
          rawSettings: () => Promise.resolve({}),
          activeTaskByIssue: () => {
            callOrder.push("activeTaskByIssue");

            return Promise.resolve(null);
          },
          openPrForBranch: () => Promise.resolve(null),
          addLabel: () => Promise.resolve(),
          comment: () => Promise.resolve(),
        }),
    });

    await fire("github.issues.labeled", {
      repo: "acme/widgets",
      label: "lore:implementation",
      issue: {
        number: 99,
        html_url: "https://github.com/acme/widgets/issues/99",
        labels: ["lore:implementation"],
      },
    });

    expect(reported).toEqual(["visit-abc"]);
    const reportIdx = callOrder.indexOf("reportTriageGate");
    const activeIdx = callOrder.indexOf("activeTaskByIssue");

    expect(reportIdx).toBeGreaterThanOrEqual(0);
    expect(reportIdx).toBeLessThan(activeIdx);
  });

  it("priority:high on a parked triage run reports to the human-gate visit visit-abc", async () => {
    const reported: string[] = [];
    const { fire } = triageScene({
      findParkedTriageVisit: () => Promise.resolve("visit-abc"),
      reportTriageGate: (visitId) => {
        reported.push(visitId);

        return Promise.resolve();
      },
    });

    await fire("github.issues.labeled", {
      repo: "acme/widgets",
      label: "priority:high",
      issue: { number: 99, labels: ["priority:high"] },
    });

    expect(reported).toEqual(["visit-abc"]);
  });
});

describe("repoEventHandlers — reporter comment re-triage loop (T017, FR26)", () => {
  it("reporter comment on a needs-reproduction issue re-applies triage: needs-triage", async () => {
    expect(
      await deliverComment(55, ["triage: needs-reproduction"], "alice"),
    ).toEqual([
      "unlabel #55 triage: needs-reproduction",
      "label #55 triage: needs-triage",
    ]);
  });

  it("reporter comment on an unable-to-reproduce issue re-applies triage: needs-triage", async () => {
    expect(
      await deliverComment(66, ["triage: unable-to-reproduce", "bug"], "alice"),
    ).toEqual([
      "unlabel #66 triage: unable-to-reproduce",
      "label #66 triage: needs-triage",
    ]);
  });

  it("a reporter comment leaves issue #55, labelled needs-triage and needs-reproduction, with needs-triage as its only triage label, so the sweep picks it up", async () => {
    const before = [
      "triage: needs-triage",
      "triage: needs-reproduction",
      "bug",
    ];
    const steps = await deliverComment(55, before, "alice");
    const named = (verb: string) =>
      steps
        .filter((step) => step.startsWith(`${verb} #55 `))
        .map((step) => step.slice(`${verb} #55 `.length));
    const labels = new Set([
      ...before.filter((label) => !named("unlabel").includes(label)),
      ...named("label"),
    ]);

    expect({
      labels: [...labels].sort(),
      awaitingTriage: awaitingTriage({
        url: "",
        number: 55,
        labels: [...labels],
      }),
    }).toEqual({
      labels: ["bug", "triage: needs-triage"],
      awaitingTriage: true,
    });
  });

  it("a comment by a bot account on needs-reproduction issue #55 adds no label", async () => {
    expect(
      await deliverComment(
        55,
        ["triage: needs-reproduction"],
        "lore-agent[bot]",
      ),
    ).toEqual([]);
  });

  it("a comment on issue #77 labelled bug adds no label", async () => {
    expect(await deliverComment(77, ["bug"], "alice")).toEqual([]);
  });

  it("a comment with no author on needs-reproduction issue #55 adds no label", async () => {
    const { handlers, steps } = scene();

    await handlers.get("github.issue_comment.on_issue")?.({
      repo: "acme/widgets",
      issue: { number: 55, labels: ["triage: needs-reproduction"] },
    });

    expect(steps).toEqual([]);
  });
});

async function deliverComment(
  issueNumber: number,
  labels: readonly string[],
  author: string,
): Promise<string[]> {
  const { handlers, steps } = scene();
  const payload = {
    action: "created",
    repository: { full_name: "acme/widgets" },
    issue: { number: issueNumber, labels: labels.map((name) => ({ name })) },
    comment: {
      id: 7,
      body: "here is how to reproduce it",
      user: { login: author },
      author_association: "NONE",
    },
    sender: { login: author, id: 9 },
  };

  for (const event of mapGitHubEvent("issue_comment", payload, "d-comment")) {
    await handlers.get(event.eventName)?.(event.params);
  }

  return steps;
}
