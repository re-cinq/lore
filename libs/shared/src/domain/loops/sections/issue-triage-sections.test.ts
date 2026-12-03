import { describe, expect, it } from "vitest";
import {
  readIssueTriage,
  triageBuckets,
  type TriageIssue,
  type TriageReads,
} from "./issue-triage-sections.js";

const issue = (number: number, label?: string) => ({
  number,
  title: `Issue ${number}`,
  url: `https://github.com/acme/widgets/issues/${number}`,
  labels: label ? [label] : [],
});

describe("triageBuckets", () => {
  it("puts #1 with an open run under current with its stages, #2 needs-triage in the backlog, #3 needs-priority under recent", () => {
    const buckets = triageBuckets(
      [
        issue(1, "triage: diagnosed"),
        issue(2, "triage: needs-triage"),
        issue(3, "triage: needs-priority"),
      ],
      [
        {
          id: "run-1",
          issueNumber: "1",
          pipeline: [{ node_id: "verify", state: "running" }],
        },
      ],
    );

    expect({
      current: buckets.current.map((r) => [r.issue_number, r.state, r.run_id]),
      stages: buckets.current[0].pipeline,
      backlog: buckets.backlog.map((r) => r.issue_number),
      recent: buckets.recent.map((r) => r.issue_number),
      parked: buckets.parked,
    }).toEqual({
      current: [[1, "diagnosed", "run-1"]],
      stages: [{ node_id: "verify", state: "running" }],
      backlog: [2],
      recent: [3],
      parked: [],
    });
  });

  it("parks #8, whose run waits at human-gate for a person to queue it, with its run, and keeps #9's running verify under current", () => {
    const buckets = triageBuckets(
      [issue(8, "triage: diagnosed"), issue(9, "triage: diagnosed")],
      [
        {
          id: "run-8",
          issueNumber: "8",
          pipeline: [
            { node_id: "verify", state: "success" },
            { node_id: "human-gate", state: "waiting" },
          ],
        },
        {
          id: "run-9",
          issueNumber: "9",
          pipeline: [{ node_id: "verify", state: "running" }],
        },
      ],
    );

    expect({
      parked: buckets.parked.map((r) => [r.issue_number, r.run_id]),
      current: buckets.current.map((r) => r.issue_number),
    }).toEqual({ parked: [[8, "run-8"]], current: [9] });
  });

  it("parks needs-reproduction, failed and a diagnosed issue no run is working, and leaves out an issue with no triage label", () => {
    const buckets = triageBuckets(
      [
        issue(4, "triage: needs-reproduction"),
        issue(5, "triage: failed"),
        issue(6, "triage: diagnosed"),
        issue(7, "bug"),
      ],
      [],
    );

    expect(buckets.parked.map((r) => [r.issue_number, r.state])).toEqual([
      [4, "needs-reproduction"],
      [5, "failed"],
      [6, "diagnosed"],
    ]);
  });

  it("shows an unlabelled issue a run took up as triaging under current", () => {
    const buckets = triageBuckets(
      [{ number: 8, title: "Crash", labels: ["lore:triage"] }],
      [{ id: "run-8", issueNumber: "8", pipeline: [] }],
    );

    expect(buckets.current.map((r) => [r.issue_number, r.state])).toEqual([
      [8, "triaging"],
    ]);
  });

  it("reads #9 carrying needs-triage and needs-priority as needs-priority, since triage never removes a label", () => {
    const buckets = triageBuckets(
      [
        {
          number: 9,
          title: "Done",
          labels: [
            "triage: needs-triage",
            "triage: diagnosed",
            "triage: needs-priority",
          ],
        },
      ],
      [],
    );

    expect({
      recent: buckets.recent.map((r) => [r.issue_number, r.state]),
      backlog: buckets.backlog,
    }).toEqual({ recent: [[9, "needs-priority"]], backlog: [] });
  });
});

describe("triageBuckets on an issue GitHub gave no labels", () => {
  it("shows #5, with no labels and an open run on it, as triaging under current", () => {
    const buckets = triageBuckets(
      [{ number: 5, title: "Issue 5" }],
      [{ id: "run-5", issueNumber: "5", pipeline: [] }],
    );

    expect(buckets.current.map((r) => [r.issue_number, r.state])).toEqual([
      [5, "triaging"],
    ]);
  });
});

const openIssue = (number: number, labels: string[] = []): TriageIssue => ({
  ...issue(number),
  state: "open",
  labels,
});

const BOTH_LABELS = ["triage: needs-triage", "triage: diagnosed"];

const LISTED: Record<string, TriageIssue[]> = {
  "triage: needs-triage": [openIssue(1, BOTH_LABELS)],
  "triage: diagnosed": [openIssue(1, BOTH_LABELS)],
};

const READ: Record<number, TriageIssue | null> = {
  50: openIssue(50),
  51: { ...openIssue(51), state: "closed" },
  52: null,
};

function triageReads(over: Partial<TriageReads> = {}) {
  const listed: unknown[] = [];
  const read: number[] = [];
  const reads: TriageReads = {
    openRuns: async () => [],
    issues: {
      list: async (filter) => {
        listed.push(filter.labels);

        return LISTED[filter.labels[0]] ?? [];
      },
      get: async (number) => {
        read.push(number);

        return READ[number] ?? null;
      },
    },
    ...over,
  };

  return { listed, read, reads };
}

describe("readIssueTriage", () => {
  it("asks the open issues of each of the nine triage labels and lists #1, carrying two of them, once as diagnosed", async () => {
    const { listed, reads } = triageReads();

    const sections = await readIssueTriage(reads);

    expect({
      listed,
      parked: sections.parked.map((r) => [r.issue_number, r.state]),
    }).toEqual({
      listed: [
        "failed",
        "needs-priority",
        "not-actionable",
        "unable-to-reproduce",
        "needs-reproduction",
        "skipped",
        "diagnosed",
        "reproduced",
        "needs-triage",
      ].map((state) => [`triage: ${state}`]),
      parked: [[1, "diagnosed"]],
    });
  });

  it("reads #50, #51 and #52, which runs took up before any label, and not labelled #1; shows open #50 as triaging and leaves closed #51 and gone #52 out", async () => {
    const run = (id: string, issueNumber: string | undefined) => ({
      id,
      issueNumber,
      pipeline: [],
    });
    const { read, reads } = triageReads({
      openRuns: async () => [
        run("run-1", "1"),
        run("run-50", "50"),
        run("run-51", "51"),
        run("run-52", "52"),
        run("run-x", undefined),
      ],
    });

    const sections = await readIssueTriage(reads);

    expect({
      read,
      current: sections.current.map((r) => [r.issue_number, r.state]),
    }).toEqual({
      read: [50, 51, 52],
      current: [
        [1, "diagnosed"],
        [50, "triaging"],
      ],
    });
  });

  it("reads #50, which two open runs took up, once and shows it once with the first run", async () => {
    const { read, reads } = triageReads({
      openRuns: async () => [
        { id: "run-a", issueNumber: "50", pipeline: [] },
        { id: "run-b", issueNumber: "50", pipeline: [] },
      ],
    });

    const sections = await readIssueTriage(reads);

    expect({
      read,
      current: sections.current.map((r) => [r.issue_number, r.run_id]),
    }).toEqual({ read: [50], current: [[50, "run-a"]] });
  });

  it("rejects with the code host's error when an issue a run took up cannot be read", async () => {
    const { reads } = triageReads({
      openRuns: async () => [{ id: "run-50", issueNumber: "50", pipeline: [] }],
    });

    reads.issues.get = () => Promise.reject(new Error("GitHub 502"));

    await expect(readIssueTriage(reads)).rejects.toThrow(
      new Error("GitHub 502"),
    );
  });

  it("rejects with the floor's error when the open runs throw before reading, leaving the label lists that failed meanwhile handled", async () => {
    const listFailed = Promise.reject(new Error("GitHub unavailable"));
    const { reads } = triageReads({
      openRuns: () => {
        throw new Error("floor not configured");
      },
    });

    reads.issues.list = () => listFailed;

    await expect(readIssueTriage(reads)).rejects.toThrow(
      new Error("floor not configured"),
    );
  });
});
