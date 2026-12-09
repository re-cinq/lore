import { STARTER_PASSES } from "../starter-check.fixtures.js";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Tools } from "@re-cinq/floor-station";
import { LORE_INGEST_WORKFLOW_PATH } from "@re-cinq/lore-shared";
import {
  enrolRepo,
  type EnrolRepoDeps,
  type EnrolTarget,
} from "@re-cinq/lore-shared/onboard/enrol-repo.js";
import type { AuditLogEntry } from "@re-cinq/lore-shared/project/audit/audit-port.js";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";
import { enrolHandle } from "./station.js";

const SAVED_INGEST_URL = process.env.LORE_INGEST_URL;

const TOOLS: Tools = {
  read: () => Promise.resolve(Buffer.from("")),
  produce: () => Promise.resolve(),
  modelCall: () => Promise.resolve(),
  start: () => Promise.reject(new Error("unexpected start")),
  signal: new AbortController().signal,
};

describe("onboard-enrol station ticket forwarding acceptance (FR-2.7)", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_URL = "https://lore.example.test";
  });

  afterEach(() => {
    restoreIngestUrl(SAVED_INGEST_URL);
  });

  it("forwards issue_number from needs as issueNumber when present", async () => {
    const enrolled: EnrolTarget[] = [];
    const handle = enrolHandle({
      ...STARTER_PASSES,
      enrol: (target) => {
        enrolled.push(target);

        return Promise.resolve({ committed: [], attention: "" });
      },
    });

    await handle(
      {
        visitId: "visit-enrol",
        ...runCoordinates,
        iteration: 1,
        needs: {
          target: "https://github.com/re-cinq/app@lore/onboard/app-1234abcd",
          task_id: "task-1",
          issue_number: "42",
        },
      },
      TOOLS,
    );

    expect(enrolled).toEqual([
      {
        repo: "re-cinq/app",
        githubRepo: "re-cinq/app",
        branch: "lore/onboard/app-1234abcd",
        taskId: "task-1",
        issueNumber: 42,
        first: true,
        run: { runId: "run-1", startedBy: "person:1004", githubRepoId: 9001 },
      },
    ]);
  });

  it.each(["12abc", "-3", "0", "abc", "", "99999999999999999999"])(
    "forwards no issueNumber when issue_number is %j, which names no ticket",
    async (issueNumber) => {
      const enrolled: EnrolTarget[] = [];
      const handle = enrolHandle({
        ...STARTER_PASSES,
        enrol: (target) => {
          enrolled.push(target);

          return Promise.resolve({ committed: [], attention: "" });
        },
      });

      await handle(
        {
          visitId: "visit-enrol",
          ...runCoordinates,
          iteration: 1,
          needs: {
            target: "https://github.com/re-cinq/app@lore/onboard/app-1234abcd",
            task_id: "task-1",
            issue_number: issueNumber,
          },
        },
        TOOLS,
      );

      expect(enrolled.map((target) => target.issueNumber)).toEqual([undefined]);
    },
  );

  it("comments gaps on issue_number, audits onboard_files_failed, and reports success so onboard dispatches author", async () => {
    const { deps, comments, audited } = createGapEnrolDeps();
    const handle = enrolHandle({
      ...STARTER_PASSES,
      enrol: (target) => enrolRepo(deps, target),
    });

    const report = await handle(
      {
        visitId: "visit-enrol",
        ...runCoordinates,
        iteration: 1,
        needs: {
          target: "https://github.com/re-cinq/app@lore/onboard/app-1234abcd",
          task_id: "task-1",
          issue_number: "42",
        },
      },
      TOOLS,
    );

    expect(comments).toEqual([
      { number: 42, body: report.produced?.attention ?? "" },
    ]);
    expect(
      audited.filter((row) => row.event_type === "onboard_files_failed"),
    ).toMatchObject([
      {
        event_type: "onboard_files_failed",
        task_id: "task-1",
        repo: "re-cinq/app",
      },
    ]);
    expect({
      outcome: report.outcome,
      dispatched: dispatchedStationAfterEnrol(report.outcome),
    }).toEqual({ outcome: "success", dispatched: "onboard-author" });
  });

  it("audits onboard_files_failed without commenting and reports success so onboard dispatches author when there is no issue_number", async () => {
    const { deps, comments, audited } = createGapEnrolDeps();
    const handle = enrolHandle({
      ...STARTER_PASSES,
      enrol: (target) => enrolRepo(deps, target),
    });

    const report = await handle(
      {
        visitId: "visit-enrol",
        ...runCoordinates,
        iteration: 1,
        needs: {
          target: "https://github.com/re-cinq/app@lore/onboard/app-1234abcd",
          task_id: "task-1",
        },
      },
      TOOLS,
    );

    expect(comments).toEqual([]);
    expect(
      audited.filter((row) => row.event_type === "onboard_files_failed"),
    ).toMatchObject([
      {
        event_type: "onboard_files_failed",
        task_id: "task-1",
        repo: "re-cinq/app",
      },
    ]);
    expect({
      outcome: report.outcome,
      dispatched: dispatchedStationAfterEnrol(report.outcome),
    }).toEqual({ outcome: "success", dispatched: "onboard-author" });
  });
});

function restoreIngestUrl(savedUrl: string | undefined): void {
  if (savedUrl === undefined) {
    delete process.env.LORE_INGEST_URL;

    return;
  }
  process.env.LORE_INGEST_URL = savedUrl;
}

function createGapEnrolDeps() {
  const comments: Array<{ number: number; body: string }> = [];
  const audited: AuditLogEntry[] = [];
  const deps: EnrolRepoDeps = {
    repo: {
      read: () => Promise.resolve(null),
      defaultBranch: () => Promise.resolve("main"),
      commitFile: (_branch: string, path: string) =>
        path === LORE_INGEST_WORKFLOW_PATH
          ? Promise.reject(new Error("Resource not accessible by integration"))
          : Promise.resolve(),
    },
    settings: {
      setRepoVariable: () => Promise.resolve(),
      setRepoSecret: () => Promise.resolve(),
    },
    ciKey: () =>
      Promise.resolve({
        token: "repo-ci-key",
        ciAuth: "token",
        workflowMoved: false,
      }),
    issues: {
      createLabels: () => Promise.resolve(),
      comment: (number: number, body: string) => {
        comments.push({ number, body });

        return Promise.resolve();
      },
    },
    audit: (entry: AuditLogEntry) => {
      audited.push(entry);

      return Promise.resolve();
    },
  };

  return { deps, comments, audited };
}

function dispatchedStationAfterEnrol(outcome: string): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const yamlPath = resolve(
    here,
    "../../../../../libs/assembly-lines/src/floor-pipelines/onboard.yaml",
  );
  const yamlText = readFileSync(yamlPath, "utf-8");
  const nextNode = nextNodeFromEnrol(yamlText, outcome);

  return stationOfNode(yamlText, nextNode);
}

function nextNodeFromEnrol(yamlText: string, outcome: string): string {
  const edgePattern = new RegExp(
    `- from: enrol\\s+to: (\\S+)\\s+on: ${outcome}\\b`,
  );

  return edgePattern.exec(yamlText)?.[1] ?? "";
}

function stationOfNode(yamlText: string, nodeId: string): string {
  if (!nodeId) {
    return "";
  }
  const nodePattern = new RegExp(`- id: ${nodeId}\\s+station: (\\S+)`);

  return nodePattern.exec(yamlText)?.[1] ?? "";
}
