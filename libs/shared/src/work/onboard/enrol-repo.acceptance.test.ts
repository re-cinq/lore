import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AuditLogEntry } from "../../outbound/project/audit/audit-port.js";
import { LORE_INGEST_WORKFLOW_PATH } from "../ingest-workflow.js";
import { enrolRepo, type EnrolRepoDeps } from "./enrol-repo.js";
import { onboardAttentionSection } from "./onboard-attention.js";

const saved = {
  url: process.env.LORE_INGEST_URL,
  token: process.env.LORE_INGEST_TOKEN,
};

beforeEach(() => {
  process.env.LORE_INGEST_URL = "https://lore.example.test";
  process.env.LORE_INGEST_TOKEN = "test-ingest-token";
});

afterEach(() => {
  restoreEnv("LORE_INGEST_URL", saved.url);
  restoreEnv("LORE_INGEST_TOKEN", saved.token);
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];

    return;
  }
  process.env[name] = value;
}

function createEnrolScene() {
  const comments: Array<{ number: number; body: string }> = [];
  const audited: AuditLogEntry[] = [];
  const deps: EnrolRepoDeps = {
    repo: {
      read: () => Promise.resolve(null),
      defaultBranch: () => Promise.resolve("main"),
      commitFile: (_branch: string, path: string) =>
        path === LORE_INGEST_WORKFLOW_PATH
          ? Promise.reject(
              new Error(
                "refusing to allow a GitHub App to create or update workflow `.github/workflows/lore-ingest.yml` without `workflows` permission",
              ),
            )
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

describe("onboard enrolment gaps acceptance (FR-2.7)", () => {
  it("mentions Update setup instead of fix-ingest button when workflowsPermissionDenied is true", () => {
    const section = onboardAttentionSection({
      failures: [
        {
          step: LORE_INGEST_WORKFLOW_PATH,
          error: "Resource not accessible by integration",
        },
      ],
      configFailures: [],
      workflowsPermissionDenied: true,
    });

    expect(section).toContain("Update setup");
    expect(section).not.toContain("fix-ingest button");
  });

  it("posts Needs attention as a comment on issueNumber and audits onboard_files_failed when gaps occur", async () => {
    const { deps, comments, audited } = createEnrolScene();

    const enrolment = await enrolRepo(deps, {
      repo: "re-cinq/app",
      branch: "lore/onboard/1234abcd",
      taskId: "task-1",
      issueNumber: 42,
    });

    expect(enrolment.attention).toContain("## Needs attention");
    expect(comments).toEqual([{ number: 42, body: enrolment.attention }]);
    expect(audited).toMatchObject([
      {
        event_type: "onboard_files_failed",
        task_id: "task-1",
        repo: "re-cinq/app",
      },
    ]);
  });

  it("writes no comment on issueNumber when enrolment left no gap", async () => {
    const { deps, comments } = createEnrolScene();

    deps.repo.commitFile = () => Promise.resolve();

    const enrolment = await enrolRepo(deps, {
      repo: "re-cinq/app",
      branch: "lore/onboard/1234abcd",
      taskId: "task-1",
      issueNumber: 42,
    });

    expect(enrolment.attention).toBe("");
    expect(comments).toEqual([]);
  });

  it("writes no comment but still audits and returns attention when there is no issueNumber", async () => {
    const { deps, comments, audited } = createEnrolScene();

    const enrolment = await enrolRepo(deps, {
      repo: "re-cinq/app",
      branch: "lore/onboard/1234abcd",
      taskId: "task-1",
    });

    expect(enrolment.attention).toContain("## Needs attention");
    expect(comments).toEqual([]);
    expect(audited).toMatchObject([{ event_type: "onboard_files_failed" }]);
  });

  it("rejects when the ticket comment fails instead of reporting the gaps as delivered", async () => {
    const { deps, audited } = createEnrolScene();

    deps.issues.comment = () => Promise.reject(new Error("GitHub 502"));

    await expect(
      enrolRepo(deps, {
        repo: "re-cinq/app",
        branch: "lore/onboard/1234abcd",
        taskId: "task-1",
        issueNumber: 42,
      }),
    ).rejects.toThrow("GitHub 502");
    expect(audited).toMatchObject([{ event_type: "onboard_files_failed" }]);
  });

  it("still returns attention and audits when the issues port cannot comment", async () => {
    const { deps, audited } = createEnrolScene();
    const issues = { createLabels: () => Promise.resolve() };

    const enrolment = await enrolRepo(
      { ...deps, issues },
      {
        repo: "re-cinq/app",
        branch: "lore/onboard/1234abcd",
        taskId: "task-1",
        issueNumber: 42,
      },
    );

    expect(enrolment.attention).toContain("## Needs attention");
    expect(audited).toMatchObject([{ event_type: "onboard_files_failed" }]);
  });

  it.each([
    "Resource not accessible by integration",
    "refusing to allow a GitHub App to create or update workflow `.github/workflows/lore-ingest.yml` without `workflows` permission",
  ])(
    "names the missing Workflows App permission on the ticket comment and audit when workflow commit fails with %j",
    async (workflowError) => {
      const { deps, comments, audited } = createEnrolScene();

      deps.repo.commitFile = (_branch: string, path: string) =>
        path === LORE_INGEST_WORKFLOW_PATH
          ? Promise.reject(new Error(workflowError))
          : Promise.resolve();

      const enrolment = await enrolRepo(deps, {
        repo: "re-cinq/app",
        branch: "lore/onboard/1234abcd",
        taskId: "task-1",
        issueNumber: 42,
      });

      expect(comments).toEqual([{ number: 42, body: enrolment.attention }]);
      expect(enrolment.attention).toContain(
        "GitHub rejected the workflow files: Grant the Lore GitHub App the 'Workflows: Read & write' permission and accept the install update on the target org. Then re-run onboarding (or use the dashboard's Update setup action).",
      );
      expect(audited).toMatchObject([
        {
          event_type: "onboard_files_failed",
          payload: { workflows_permission_denied: true },
        },
      ]);
    },
  );

  it("omits the missing Workflows App permission hint when a workflow commit fails with a bare HTTP status", async () => {
    const { deps, comments, audited } = createEnrolScene();

    deps.repo.commitFile = (_branch: string, path: string) =>
      path === LORE_INGEST_WORKFLOW_PATH
        ? Promise.reject(new Error("HTTP 403 Forbidden"))
        : Promise.resolve();

    const enrolment = await enrolRepo(deps, {
      repo: "re-cinq/app",
      branch: "lore/onboard/1234abcd",
      taskId: "task-1",
      issueNumber: 42,
    });

    expect(comments).toEqual([{ number: 42, body: enrolment.attention }]);
    expect(enrolment.attention).not.toContain(
      "GitHub rejected the workflow files",
    );
    expect(audited).toMatchObject([
      {
        event_type: "onboard_files_failed",
        payload: { workflows_permission_denied: false },
      },
    ]);
  });

  it("comments failed callback configuration on issueNumber and audits config_failures while still committing files", async () => {
    const { deps, comments, audited } = createEnrolScene();

    deps.repo.commitFile = () => Promise.resolve();
    deps.settings.setRepoVariable = () =>
      Promise.reject(new Error("variable write denied"));
    deps.settings.setRepoSecret = () =>
      Promise.reject(new Error("secret write denied"));

    const enrolment = await enrolRepo(deps, {
      repo: "re-cinq/app",
      branch: "lore/onboard/1234abcd",
      taskId: "task-1",
      issueNumber: 42,
    });

    expect(enrolment.committed).toContain(LORE_INGEST_WORKFLOW_PATH);
    expect(comments).toEqual([{ number: 42, body: enrolment.attention }]);
    expect({
      hasVariableGap: enrolment.attention.includes(
        "the `LORE_INGEST_URL` repo variable could not be set: variable write denied",
      ),
      hasSecretGap: enrolment.attention.includes(
        "the `LORE_INGEST_TOKEN` repo secret could not be set: secret write denied",
      ),
      audited,
    }).toMatchObject({
      hasVariableGap: true,
      hasSecretGap: true,
      audited: [
        {
          event_type: "onboard_files_failed",
          task_id: "task-1",
          repo: "re-cinq/app",
          payload: {
            failed_files: [],
            config_failures: [
              "the `LORE_INGEST_URL` repo variable could not be set: variable write denied",
              "the `LORE_CI_AUTH` repo variable could not be set: variable write denied",
              "the `LORE_INGEST_TOKEN` repo secret could not be set: secret write denied",
              expect.stringContaining("Lore revoked no earlier CI key"),
            ],
            workflows_permission_denied: false,
          },
        },
      ],
    });
  });
});
