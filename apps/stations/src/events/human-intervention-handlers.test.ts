import { describe, expect, it, vi } from "vitest";

const record = vi.hoisted(() => vi.fn());

vi.mock("@re-cinq/lore-shared/otel/metrics.js", () => ({
  recordHumanIntervention: record,
}));

import { humanInterventionHandlers } from "./human-intervention-handlers.js";

const handlers = humanInterventionHandlers();
const LOOP = "lore/implementation-loop/issue-7";

describe("humanInterventionHandlers", () => {
  it("counts a person's unmerged close of a loop PR once and ignores bots, merged closes and other branches", async () => {
    record.mockClear();
    const close = handlers.get("github.pull_request.closed")!;
    const base = { repo: "acme/app", merged: false, branch: LOOP };

    await close({ ...base, sender_login: "alice" });
    await close({ ...base, sender_login: "lore-agent[bot]" });
    await close({ ...base, merged: true, sender_login: "alice" });
    await close({ ...base, branch: "feature/x", sender_login: "alice" });

    expect(record.mock.calls).toEqual([["acme/app", "pr_closed_unmerged"]]);
  });

  it("counts one human_commit per person-authored commit on a loop branch and nothing on main", async () => {
    record.mockClear();
    const push = handlers.get("github.push")!;

    await push({
      repo: "acme/app",
      branch: LOOP,
      commit_authors: ["alice", "lore-agent[bot]", "bob"],
    });
    await push({ repo: "acme/app", branch: "main", commit_authors: ["alice"] });

    expect(record.mock.calls).toEqual([
      ["acme/app", "human_commit"],
      ["acme/app", "human_commit"],
    ]);
  });
});

describe("humanInterventionHandlers refusals on malformed params", () => {
  it("counts nothing when the actor login is missing, empty or not a string", async () => {
    record.mockClear();
    const close = handlers.get("github.pull_request.closed")!;
    const unlabeled = handlers.get("github.issues.unlabeled")!;
    const edited = handlers.get("github.issues.edited")!;
    const issue = { labels: ["priority:high"] };

    for (const sender_login of [undefined, "", 42, null, { login: "alice" }]) {
      await close({
        repo: "acme/app",
        merged: false,
        branch: LOOP,
        sender_login,
      });
      await unlabeled({
        repo: "acme/app",
        label: "lore:blocked",
        sender_login,
      });
      await edited({ repo: "acme/app", issue, sender_login });
    }

    expect(record).not.toHaveBeenCalled();
  });

  it("counts nothing for a loop push whose commit authors are missing, not a list, empty or not strings", async () => {
    record.mockClear();
    const push = handlers.get("github.push")!;

    await push({ repo: "acme/app", branch: LOOP });
    await push({ repo: "acme/app", branch: LOOP, commit_authors: "alice" });
    await push({
      repo: "acme/app",
      branch: LOOP,
      commit_authors: ["", null, 7, { username: "alice" }],
    });
    await push({
      repo: "acme/app",
      branch: undefined,
      commit_authors: ["alice"],
    });
    await push({
      repo: "acme/app",
      branch: "xlore/implementation-loop/issue-7",
      commit_authors: ["alice"],
    });

    expect(record).not.toHaveBeenCalled();
  });

  it("counts nothing for an edit whose issue or labels are missing or malformed, or for an unlabel of a label merely like lore:blocked", async () => {
    record.mockClear();
    const edited = handlers.get("github.issues.edited")!;
    const unlabeled = handlers.get("github.issues.unlabeled")!;

    await edited({ repo: "acme/app", sender_login: "alice" });
    await edited({
      repo: "acme/app",
      issue: { labels: "priority:high" },
      sender_login: "alice",
    });
    await edited({
      repo: "acme/app",
      issue: { labels: [{ name: "priority:high" }, 3] },
      sender_login: "alice",
    });
    await edited({
      repo: "acme/app",
      issue: { labels: ["xpriority:high"] },
      sender_login: "alice",
    });
    await unlabeled({
      repo: "acme/app",
      label: "lore:blocked-later",
      sender_login: "alice",
    });
    await unlabeled({
      repo: "acme/app",
      label: ["lore:blocked"],
      sender_login: "alice",
    });

    expect(record).not.toHaveBeenCalled();
  });

  it("counts nothing for an event that names no repository, rather than a series under an undefined repo", async () => {
    record.mockClear();

    await handlers.get("github.pull_request.closed")!({
      merged: false,
      branch: LOOP,
      sender_login: "alice",
    });
    await handlers.get("github.push")!({
      branch: LOOP,
      commit_authors: ["alice"],
    });
    await handlers.get("github.issues.unlabeled")!({
      label: "lore:blocked",
      sender_login: "alice",
    });
    await handlers.get("github.issues.edited")!({
      issue: { labels: ["priority:high"] },
      sender_login: "alice",
    });

    expect(record).not.toHaveBeenCalled();
  });
});

describe("humanInterventionHandlers — agent commit author", () => {
  it("ignores commits authored as Lore Agent while counting a person's commit in the same loop push", async () => {
    record.mockClear();
    const push = handlers.get("github.push")!;

    await push({
      repo: "acme/app",
      branch: LOOP,
      commit_authors: ["Lore Agent", "alice"],
    });

    expect(record.mock.calls).toEqual([["acme/app", "human_commit"]]);
  });
});
