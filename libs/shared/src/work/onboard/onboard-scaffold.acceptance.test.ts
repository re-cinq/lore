import { describe, expect, it } from "vitest";
import { commitOnboardScaffold } from "./onboard-scaffold.js";
import { identityWorkflow } from "../identity-workflow.js";
import {
  ingestWorkflowContent,
  LORE_INGEST_WORKFLOW_PATH,
} from "../ingest-workflow.js";
import {
  TRACE_IMPACT_WORKFLOW_PATH,
  TRACE_IMPACT_WORKFLOW_CONTENT,
} from "../trace-impact-workflow.js";

describe("commitOnboardScaffold", () => {
  it("commits a Lore-owned file when the branch's copy differs from the canonical content", async () => {
    const commits: string[] = [];
    const repo = {
      read: (path: string) => {
        if (path === LORE_INGEST_WORKFLOW_PATH) {
          return Promise.resolve("drifted content");
        }

        if (path === TRACE_IMPACT_WORKFLOW_PATH) {
          return Promise.resolve(TRACE_IMPACT_WORKFLOW_CONTENT);
        }

        return Promise.resolve("some current content");
      },
      defaultBranch: () => Promise.resolve("main"),
      commitFile: (branch: string, path: string) => {
        commits.push(path);

        return Promise.resolve();
      },
    };

    const result = await commitOnboardScaffold(repo, "main");

    expect(commits).toContain(LORE_INGEST_WORKFLOW_PATH);
    expect(commits).not.toContain(TRACE_IMPACT_WORKFLOW_PATH);
    expect(result.failures).toEqual([]);
  });

  it("commits the ingest workflow naming develop, in the two-mode and in the moved form, on a repository whose default branch is develop", async () => {
    const forms = ["two-mode", "moved"] as const;
    const written = await Promise.all(
      forms.map(async (form) => {
        const { repo, committed } = developRepo(new Map());

        await commitOnboardScaffold(repo, "lore/onboard/task-1", form);

        return committed.get(LORE_INGEST_WORKFLOW_PATH);
      }),
    );

    expect(written).toEqual([
      ingestWorkflowContent("develop"),
      identityWorkflow(ingestWorkflowContent("develop")),
    ]);
  });

  it("commits no ingest workflow to a develop repository that already holds the one naming develop, and replaces the one naming main", async () => {
    const holding = async (installed: string) => {
      const { repo, committed } = developRepo(
        new Map([[LORE_INGEST_WORKFLOW_PATH, installed]]),
      );

      await commitOnboardScaffold(repo, "lore/onboard/task-1");

      return committed.has(LORE_INGEST_WORKFLOW_PATH);
    };

    expect({
      namingDevelop: await holding(ingestWorkflowContent("develop")),
      namingMain: await holding(ingestWorkflowContent("main")),
    }).toEqual({ namingDevelop: false, namingMain: true });
  });

  it("records the ingest workflow as failed and still commits the trace-impact workflow when the default branch cannot be read", async () => {
    const { repo, committed } = developRepo(new Map());
    const result = await commitOnboardScaffold(
      {
        ...repo,
        defaultBranch: () => Promise.reject(new Error("GitHub said 502")),
      },
      "lore/onboard/task-1",
    );

    expect({
      failures: result.failures,
      ingest: committed.has(LORE_INGEST_WORKFLOW_PATH),
      trace: committed.has(TRACE_IMPACT_WORKFLOW_PATH),
    }).toEqual({
      failures: [{ step: LORE_INGEST_WORKFLOW_PATH, error: "GitHub said 502" }],
      ingest: false,
      trace: true,
    });
  });
});

function developRepo(installed: Map<string, string>) {
  const committed = new Map<string, string>();
  const repo = {
    read: (path: string) => Promise.resolve(installed.get(path) ?? null),
    defaultBranch: () => Promise.resolve("develop"),
    commitFile: (_branch: string, path: string, content: string) => {
      committed.set(path, content);

      return Promise.resolve();
    },
  };

  return { repo, committed };
}
