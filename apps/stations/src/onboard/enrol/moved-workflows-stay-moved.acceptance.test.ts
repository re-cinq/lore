import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  identityWorkflow,
  LORE_INGEST_WORKFLOW_CONTENT,
  LORE_INGEST_WORKFLOW_PATH,
  TRACE_IMPACT_WORKFLOW_CONTENT,
  TRACE_IMPACT_WORKFLOW_PATH,
} from "@re-cinq/lore-shared";
import {
  enrolRepo,
  type EnrolRepoDeps,
} from "@re-cinq/lore-shared/onboard/enrol-repo.js";

const TARGET = {
  repo: "acme/app",
  branch: "lore/onboard/task-1",
  taskId: "task-1",
};
const ORIGINAL_INGEST_URL = process.env.LORE_INGEST_URL;

describe("Moved workflows stay moved during onboarding (FR-513)", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_URL = "https://lore.example.test";
  });

  afterEach(() => {
    if (ORIGINAL_INGEST_URL === undefined) {
      delete process.env.LORE_INGEST_URL;

      return;
    }
    process.env.LORE_INGEST_URL = ORIGINAL_INGEST_URL;
  });

  it("commits no change to lore-ingest.yml and lore-trace-impact.yml when enrolling a repository whose workflows are already in the moved form", async () => {
    const movedIngest = identityWorkflow(LORE_INGEST_WORKFLOW_CONTENT);
    const movedTrace = identityWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT);
    const { deps, commits } = buildRecordingDeps(
      { token: "unused-ci-token", ciAuth: "identity" },
      new Map([
        [LORE_INGEST_WORKFLOW_PATH, movedIngest],
        [TRACE_IMPACT_WORKFLOW_PATH, movedTrace],
      ]),
    );

    await enrolRepo(deps, TARGET);

    expect({
      ingestCommit: commits.get(LORE_INGEST_WORKFLOW_PATH),
      traceCommit: commits.get(TRACE_IMPACT_WORKFLOW_PATH),
    }).toEqual({
      ingestCommit: undefined,
      traceCommit: undefined,
    });
  });

  it("updates older workflow versions to the moved form when workflow_moved is true", async () => {
    const { deps, commits } = buildRecordingDeps(
      { token: "unused-ci-token", ciAuth: "identity", workflowMoved: true },
      new Map([
        [LORE_INGEST_WORKFLOW_PATH, "# lore-ingest-version: 10\nname: old\n"],
        [
          TRACE_IMPACT_WORKFLOW_PATH,
          "# lore-trace-impact-version: 2\nname: old\n",
        ],
      ]),
    );

    await enrolRepo(deps, TARGET);

    expect({
      ingestCommit: commits.get(LORE_INGEST_WORKFLOW_PATH),
      traceCommit: commits.get(TRACE_IMPACT_WORKFLOW_PATH),
    }).toEqual({
      ingestCommit: identityWorkflow(LORE_INGEST_WORKFLOW_CONTENT),
      traceCommit: identityWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT),
    });
  });

  it("updates older workflow versions to the two-mode template when workflow_moved is false", async () => {
    const { deps, commits } = buildRecordingDeps(
      { token: "unused-ci-token", ciAuth: "identity", workflowMoved: false },
      new Map([
        [LORE_INGEST_WORKFLOW_PATH, "# lore-ingest-version: 10\nname: old\n"],
        [
          TRACE_IMPACT_WORKFLOW_PATH,
          "# lore-trace-impact-version: 2\nname: old\n",
        ],
      ]),
    );

    await enrolRepo(deps, TARGET);

    expect({
      ingestCommit: commits.get(LORE_INGEST_WORKFLOW_PATH),
      traceCommit: commits.get(TRACE_IMPACT_WORKFLOW_PATH),
    }).toEqual({
      ingestCommit: LORE_INGEST_WORKFLOW_CONTENT,
      traceCommit: TRACE_IMPACT_WORKFLOW_CONTENT,
    });
  });

  it("never moves a repository back: workflows already in the moved form are left as they are even when the CI key says workflow_moved is false", async () => {
    const { deps, commits } = buildRecordingDeps(
      { token: "unused-ci-token", ciAuth: "identity", workflowMoved: false },
      new Map([
        [
          LORE_INGEST_WORKFLOW_PATH,
          identityWorkflow(LORE_INGEST_WORKFLOW_CONTENT),
        ],
        [
          TRACE_IMPACT_WORKFLOW_PATH,
          identityWorkflow(TRACE_IMPACT_WORKFLOW_CONTENT),
        ],
      ]),
    );

    await enrolRepo(deps, TARGET);

    expect({
      ingestCommit: commits.get(LORE_INGEST_WORKFLOW_PATH),
      traceCommit: commits.get(TRACE_IMPACT_WORKFLOW_PATH),
    }).toEqual({
      ingestCommit: undefined,
      traceCommit: undefined,
    });
  });

  it("leaves older lore-ingest.yml and lore-trace-impact.yml as they are when the CI key, which says whether the workflow is moved, could not be minted", async () => {
    const { deps, commits } = buildRecordingDeps(
      { token: "unused-ci-token", ciAuth: "identity" },
      new Map([
        [LORE_INGEST_WORKFLOW_PATH, "# lore-ingest-version: 10\nname: old\n"],
        [
          TRACE_IMPACT_WORKFLOW_PATH,
          "# lore-trace-impact-version: 2\nname: old\n",
        ],
      ]),
    );

    await enrolRepo(
      {
        ...deps,
        ciKey: () => Promise.reject(new Error("lore-api answered 503")),
      },
      TARGET,
    );

    expect({
      ingestCommit: commits.get(LORE_INGEST_WORKFLOW_PATH),
      traceCommit: commits.get(TRACE_IMPACT_WORKFLOW_PATH),
    }).toEqual({
      ingestCommit: undefined,
      traceCommit: undefined,
    });
  });

  it("leaves older lore-ingest.yml and lore-trace-impact.yml as they are when the CI key answers without saying whether the workflow is moved", async () => {
    const { deps, commits } = buildRecordingDeps(
      { token: "unused-ci-token", ciAuth: "identity" },
      new Map([
        [LORE_INGEST_WORKFLOW_PATH, "# lore-ingest-version: 10\nname: old\n"],
        [
          TRACE_IMPACT_WORKFLOW_PATH,
          "# lore-trace-impact-version: 2\nname: old\n",
        ],
      ]),
    );

    await enrolRepo(deps, TARGET);

    expect({
      ingestCommit: commits.get(LORE_INGEST_WORKFLOW_PATH),
      traceCommit: commits.get(TRACE_IMPACT_WORKFLOW_PATH),
    }).toEqual({
      ingestCommit: undefined,
      traceCommit: undefined,
    });
  });
});

function buildRecordingDeps(
  ciAnswer: {
    token: string;
    ciAuth: "identity" | "token";
    workflowMoved?: boolean;
  },
  existingFiles: Map<string, string>,
): {
  deps: EnrolRepoDeps;
  commits: Map<string, string>;
} {
  const commits = new Map<string, string>();
  const deps: EnrolRepoDeps = {
    repo: {
      read: (path) => Promise.resolve(existingFiles.get(path) ?? null),
      defaultBranch: () => Promise.resolve("main"),
      commitFile: (_branch, path, content) => {
        commits.set(path, content);

        return Promise.resolve();
      },
    },
    settings: {
      setRepoVariable: () => Promise.resolve(),
      setRepoSecret: () => Promise.resolve(),
    },
    ciKey: () => Promise.resolve(ciAnswer),
    issues: { createLabels: () => Promise.resolve() },
    audit: () => Promise.resolve(),
  };

  return { deps, commits };
}
