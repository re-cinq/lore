import { describe, it, expect } from "vitest";
import { mapGitHubEvent } from "./github-map.js";

const REPO = { repository: { full_name: "re-cinq/lore" } };

describe("mapGitHubEvent — human intervention fields", () => {
  it("carries the closing actor, push commit authors, and maps issues.unlabeled and issues.edited with their actor", () => {
    const closed = mapGitHubEvent(
      "pull_request",
      {
        ...REPO,
        action: "closed",
        pull_request: { number: 7, merged: false },
        sender: { id: 1, login: "alice" },
      },
      "h1",
    ).find((e) => e.eventName === "github.pull_request.closed");
    const push = mapGitHubEvent(
      "push",
      {
        ...REPO,
        ref: "refs/heads/main",
        commits: [
          { author: { username: "alice" } },
          { author: { username: "lore-agent[bot]" } },
        ],
      },
      "h2",
    ).find((e) => e.eventName === "github.push");
    const issue = { number: 7, labels: [{ name: "priority:high" }] };
    const unlabeled = mapGitHubEvent(
      "issues",
      {
        ...REPO,
        action: "unlabeled",
        label: { name: "lore:blocked" },
        issue,
        sender: { login: "alice" },
      },
      "h3",
    ).find((e) => e.eventName === "github.issues.unlabeled");
    const edited = mapGitHubEvent(
      "issues",
      { ...REPO, action: "edited", issue, sender: { login: "alice" } },
      "h4",
    ).find((e) => e.eventName === "github.issues.edited");

    expect({
      closedActor: closed?.params.sender_login,
      commitAuthors: push?.params.commit_authors,
      unlabeled: unlabeled?.params,
      edited: edited?.params,
    }).toMatchObject({
      closedActor: "alice",
      commitAuthors: ["alice", "lore-agent[bot]"],
      unlabeled: { label: "lore:blocked", sender_login: "alice" },
      edited: {
        sender_login: "alice",
        issue: { labels: ["priority:high"] },
      },
    });
  });
});

describe("mapGitHubEvent — human intervention refusals on malformed payloads", () => {
  it("maps no unlabeled or edited event without an issue, no unlabeled event without a label, and carries no sender_login that is not a string", () => {
    const issue = { number: 7, labels: [{ name: "priority:high" }] };
    const sender = { login: "alice" };
    const names = (payload: Record<string, unknown>) =>
      mapGitHubEvent("issues", { ...REPO, ...payload }, "k").map(
        (e) => e.eventName,
      );

    expect({
      unlabeledWithoutIssue: names({
        action: "unlabeled",
        label: { name: "lore:blocked" },
        sender,
      }),
      editedWithoutIssue: names({ action: "edited", sender }),
      unlabeledWithoutLabel: names({ action: "unlabeled", issue, sender }),
    }).toEqual({
      unlabeledWithoutIssue: ["github.tracker.changed"],
      editedWithoutIssue: ["github.tracker.changed"],
      unlabeledWithoutLabel: ["github.tracker.changed"],
    });

    const edited = mapGitHubEvent(
      "issues",
      { ...REPO, action: "edited", issue, sender: { login: 42 } },
      "k",
    ).find((e) => e.eventName === "github.issues.edited");
    const closed = mapGitHubEvent(
      "pull_request",
      {
        ...REPO,
        action: "closed",
        pull_request: { number: 7, merged: false },
      },
      "k",
    ).find((e) => e.eventName === "github.pull_request.closed");

    expect(edited?.params).not.toHaveProperty("sender_login");
    expect(closed?.params).not.toHaveProperty("sender_login");
  });
});

describe("mapGitHubEvent — push commit author fallbacks", () => {
  it("falls back to the author name, uses an empty string when the commit names no author, and omits commit_authors when the push has no commits", () => {
    const push = (payload: Record<string, unknown>) =>
      mapGitHubEvent(
        "push",
        {
          ...REPO,
          ref: "refs/heads/lore/implementation-loop/issue-7",
          ...payload,
        },
        "h5",
      ).find((e) => e.eventName === "github.push");

    expect(
      push({
        commits: [{ author: { name: "Alice" } }, { author: {} }, {}, null],
      })?.params.commit_authors,
    ).toEqual(["Alice", "", "", ""]);
    expect(push({})?.params).not.toHaveProperty("commit_authors");
    expect(push({ commits: [] })?.params).not.toHaveProperty("commit_authors");
  });
});

describe("mapGitHubEvent — push distinct commits", () => {
  it("keeps distinct commits, skips base-branch commits marked distinct: false on a rebase push, and omits commit_authors when none are distinct", () => {
    const push = (commits: unknown) =>
      mapGitHubEvent(
        "push",
        {
          ...REPO,
          ref: "refs/heads/lore/implementation-loop/issue-7",
          commits,
        },
        "h6",
      ).find((e) => e.eventName === "github.push");

    expect(
      push([
        { distinct: false, author: { username: "bob" } },
        { distinct: true, author: { username: "alice" } },
        { author: { name: "Lore Agent" } },
      ])?.params.commit_authors,
    ).toEqual(["alice", "Lore Agent"]);
    expect(
      push([{ distinct: false, author: { username: "bob" } }])?.params,
    ).not.toHaveProperty("commit_authors");
  });
});
