import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LORE_INGEST_WORKFLOW_PATH } from "../ingest-workflow.js";
import { TRACE_IMPACT_WORKFLOW_PATH } from "../trace-impact-workflow.js";
import { enrolRepo, type EnrolRepoDeps } from "./enrol-repo.js";

const TARGET = {
  repo: "acme/app",
  branch: "lore/onboard/task-1",
  taskId: "task-1",
};
const ORIGINAL_INGEST_URL = process.env.LORE_INGEST_URL;

describe("Step 4 onboarding enrolment (FR-273, FR-274, FR-277)", () => {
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

  it("commits the identity-token workflows, sets LORE_CI_AUTH=identity, and sets no LORE_INGEST_TOKEN secret on an install set to true", async () => {
    const state = buildRecordingDeps({
      token: "unused-ci-token",
      ciAuth: "identity",
    });

    const result = await enrolRepo(state.deps, TARGET);
    const ingestYaml = state.commits.get(LORE_INGEST_WORKFLOW_PATH) ?? "";
    const traceYaml = state.commits.get(TRACE_IMPACT_WORKFLOW_PATH) ?? "";

    expect({
      ingestRequestsIdentityToken: includesEach(ingestYaml, [
        "id-token: write",
        "contents: read",
        "vars.LORE_CI_AUTH",
        "ACTIONS_ID_TOKEN_REQUEST_URL",
      ]),
      traceRequestsIdentityToken: includesEach(traceYaml, [
        "id-token: write",
        "vars.LORE_CI_AUTH",
      ]),
      traceNamesIngestToken: traceYaml.includes("LORE_INGEST_TOKEN"),
      ciAuth: state.variables.get("LORE_CI_AUTH"),
      ingestUrl: state.variables.get("LORE_INGEST_URL"),
      secretsSet: [...state.secrets.keys()],
      attention: result.attention,
    }).toEqual({
      ingestRequestsIdentityToken: true,
      traceRequestsIdentityToken: true,
      traceNamesIngestToken: false,
      ciAuth: "identity",
      ingestUrl: "https://lore.example.test",
      secretsSet: [],
      attention: "",
    });
  });

  it("sets LORE_CI_AUTH=token and LORE_INGEST_TOKEN to the repository's stored CI token on an install set to false", async () => {
    const state = buildRecordingDeps({
      token: "lore_ci_stored_repo_token",
      ciAuth: "token",
    });

    const result = await enrolRepo(state.deps, TARGET);

    expect({
      ciAuth: state.variables.get("LORE_CI_AUTH"),
      ingestSecret: state.secrets.get("LORE_INGEST_TOKEN"),
      attention: result.attention,
    }).toEqual({
      ciAuth: "token",
      ingestSecret: "lore_ci_stored_repo_token",
      attention: "",
    });
  });
});

function buildRecordingDeps(ciAnswer: {
  token: string;
  ciAuth: "identity" | "token";
}): {
  deps: EnrolRepoDeps;
  commits: Map<string, string>;
  variables: Map<string, string>;
  secrets: Map<string, string>;
} {
  const commits = new Map<string, string>();
  const variables = new Map<string, string>();
  const secrets = new Map<string, string>();

  const deps: EnrolRepoDeps = {
    repo: {
      read: () => Promise.resolve(null),
      defaultBranch: () => Promise.resolve("main"),
      commitFile: (_branch, path, content) => {
        commits.set(path, content);

        return Promise.resolve();
      },
    },
    settings: {
      setRepoVariable: (name, value) => {
        variables.set(name, value);

        return Promise.resolve();
      },
      setRepoSecret: (name, value) => {
        secrets.set(name, value);

        return Promise.resolve();
      },
    },
    ciKey: () => Promise.resolve(ciAnswer),
    issues: {
      createLabels: () => Promise.resolve(),
    },
    audit: () => Promise.resolve(),
  };

  return { deps, commits, variables, secrets };
}

function includesEach(text: string, parts: readonly string[]): boolean {
  return parts.every((part) => text.includes(part));
}
