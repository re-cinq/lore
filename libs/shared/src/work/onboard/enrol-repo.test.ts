import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AuditLogEntry } from "../../outbound/project/audit/audit-port.js";
import { LORE_INGEST_WORKFLOW_PATH } from "../ingest-workflow.js";
import { enrolRepo, type EnrolRepoDeps } from "./enrol-repo.js";

const REPO_OWNED = ".github/ISSUE_TEMPLATE/config.yml";

const TARGET = {
  repo: "re-cinq/app",
  branch: "lore/onboard/1234abcd",
  taskId: "task-1",
};

const saved = {
  url: process.env.LORE_INGEST_URL,
  token: process.env.LORE_INGEST_TOKEN,
  stationToken: process.env.LORE_STATION_TOKEN,
};

beforeEach(() => {
  process.env.LORE_INGEST_URL = "https://lore.example.test";
  process.env.LORE_INGEST_TOKEN = "test-ingest-token";
  delete process.env.LORE_STATION_TOKEN;
});

afterEach(() => {
  restore("LORE_INGEST_URL", saved.url);
  restore("LORE_INGEST_TOKEN", saved.token);
  restore("LORE_STATION_TOKEN", saved.stationToken);
});

function restore(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];

    return;
  }
  process.env[name] = value;
}

function scene(overrides: Partial<EnrolRepoDeps> = {}) {
  const commits: string[] = [];
  const labels: string[] = [];
  const configured: string[] = [];
  const secretValues: string[] = [];
  const audited: AuditLogEntry[] = [];
  const deps: EnrolRepoDeps = {
    repo: {
      read: () => Promise.resolve(null),
      defaultBranch: () => Promise.resolve("main"),
      commitFile: (branch, path) => {
        commits.push(`${branch} ${path}`);

        return Promise.resolve();
      },
    },
    settings: {
      setRepoVariable: (name, value) => {
        configured.push(`${name}=${value}`);

        return Promise.resolve();
      },
      setRepoSecret: (name, value) => {
        configured.push(name);
        secretValues.push(value);

        return Promise.resolve();
      },
    },
    ciKey: () =>
      Promise.resolve({
        token: "repo-ci-key",
        ciAuth: "token",
        workflowMoved: false,
      }),
    issues: {
      createLabels: (seed) => {
        labels.push(...seed.map((label) => label.name));

        return Promise.resolve();
      },
    },
    audit: (entry) => {
      audited.push(entry);

      return Promise.resolve();
    },
    ...overrides,
  };

  return { deps, commits, labels, configured, secretValues, audited };
}

describe("enrolRepo", () => {
  it("commits the ingest workflow on lore/onboard/1234abcd and reports no gap when everything lands", async () => {
    const { deps, commits } = scene();

    const enrolment = await enrolRepo(deps, TARGET);

    expect(commits).toContain(
      `lore/onboard/1234abcd ${LORE_INGEST_WORKFLOW_PATH}`,
    );
    expect(enrolment.committed).toContain(LORE_INGEST_WORKFLOW_PATH);
    expect(enrolment.attention).toBe("");
  });

  it("points a workflows-permission gap at the dashboard's Update setup action", async () => {
    const { deps } = scene({
      repo: {
        read: () => Promise.resolve(null),
        defaultBranch: () => Promise.resolve("main"),
        commitFile: (_branch, path) =>
          path === LORE_INGEST_WORKFLOW_PATH
            ? Promise.reject(
                new Error("Resource not accessible by integration"),
              )
            : Promise.resolve(),
      },
    });

    const { attention } = await enrolRepo(deps, TARGET);

    expect(attention).toContain("Update setup");
    expect(attention).not.toContain("fix-ingest button");
  });

  it("seeds the lore dispatch label and sets the ingest variable and secret on the repository", async () => {
    const { deps, labels, configured } = scene();

    await enrolRepo(deps, TARGET);

    expect(labels).toContain("lore");
    expect(configured).toEqual([
      "LORE_INGEST_URL=https://lore.example.test",
      "LORE_CI_AUTH=token",
      "LORE_INGEST_TOKEN",
    ]);
  });

  it("commits a drifted Lore-owned scaffold file back to canonical", async () => {
    const { deps, commits } = scene({
      repo: {
        read: (path) =>
          Promise.resolve(
            path === LORE_INGEST_WORKFLOW_PATH ? "divergent content" : null,
          ),
        defaultBranch: () => Promise.resolve("main"),
        commitFile: (branch, path) => {
          commits.push(`${branch} ${path}`);

          return Promise.resolve();
        },
      },
    });

    const { attention, committed } = await enrolRepo(deps, TARGET);

    expect(commits).toContain(
      `lore/onboard/1234abcd ${LORE_INGEST_WORKFLOW_PATH}`,
    );
    expect(committed).toContain(LORE_INGEST_WORKFLOW_PATH);
    expect(attention).toBe("");
  });

  it("hands back a needs-attention section naming the file that could not be committed, and audits it against task-1", async () => {
    const { deps, audited } = scene({
      repo: {
        read: () => Promise.resolve(null),
        defaultBranch: () => Promise.resolve("main"),
        commitFile: (_branch, path) =>
          path === LORE_INGEST_WORKFLOW_PATH
            ? Promise.reject(new Error("branch is protected"))
            : Promise.resolve(),
      },
    });

    const { attention } = await enrolRepo(deps, TARGET);

    expect(attention).toContain("## Needs attention");
    expect(attention).toContain(
      `- \`${LORE_INGEST_WORKFLOW_PATH}\` — branch is protected`,
    );
    expect(audited).toMatchObject([
      {
        event_type: "onboard_files_failed",
        task_id: "task-1",
        repo: "re-cinq/app",
      },
    ]);
  });

  it("writes the repository's own CI key as the repo secret, never the shared admin token the deployment holds", async () => {
    process.env.LORE_STATION_TOKEN = "lore-api-admin-token";
    const { deps, secretValues } = scene();

    await enrolRepo(deps, TARGET);

    expect(secretValues).toEqual(["repo-ci-key"]);
  });

  it("reports a CI key lore-api could not mint as a gap and leaves the repo secret as it is", async () => {
    const { deps, configured } = scene({
      ciKey: () => Promise.reject(new Error("lore-api answered 503")),
    });

    const { attention } = await enrolRepo(deps, TARGET);

    expect(configured).toEqual(["LORE_INGEST_URL=https://lore.example.test"]);
    expect(attention).toContain(
      "the repository's CI key could not be minted, so the `LORE_INGEST_TOKEN` repo secret was left as it is: lore-api answered 503",
    );
  });

  it("sets the LORE_CI_AUTH repo variable to the mode the CI key source returned, and reports a failed write as a gap", async () => {
    const ok = scene({
      ciKey: () =>
        Promise.resolve({ token: "k", ciAuth: "token", workflowMoved: false }),
    });

    await enrolRepo(ok.deps, TARGET);

    const failing = scene();
    const setVariable = failing.deps.settings.setRepoVariable;

    failing.deps.settings.setRepoVariable = (name, value) =>
      name === "LORE_CI_AUTH"
        ? Promise.reject(new Error("403"))
        : setVariable(name, value);
    const { attention } = await enrolRepo(failing.deps, TARGET);

    expect({ written: ok.configured, attention }).toMatchObject({
      written: expect.arrayContaining(["LORE_CI_AUTH=token"]),
      attention: expect.stringContaining(
        "`LORE_CI_AUTH` repo variable could not be set: 403",
      ),
    });
  });

  it("creates all eight triage:* labels on a freshly enrolled repository", async () => {
    const { deps, labels } = scene();

    await enrolRepo(deps, TARGET);

    const TRIAGE_LABELS = [
      "triage: needs-triage",
      "triage: needs-reproduction",
      "triage: reproduced",
      "triage: unable-to-reproduce",
      "triage: diagnosed",
      "triage: skipped",
      "triage: not-actionable",
      "triage: failed",
    ];

    for (const label of TRIAGE_LABELS) {
      expect(
        labels,
        `expected triage label "${label}" to be created`,
      ).toContain(label);
    }
  });

  it("writes the ingest variable and secret again on every enrolment, without reading what the repository holds", async () => {
    const { deps, configured } = scene();

    await enrolRepo(deps, TARGET);
    await enrolRepo(deps, TARGET);

    expect(configured).toEqual([
      "LORE_INGEST_URL=https://lore.example.test",
      "LORE_CI_AUTH=token",
      "LORE_INGEST_TOKEN",
      "LORE_INGEST_URL=https://lore.example.test",
      "LORE_CI_AUTH=token",
      "LORE_INGEST_TOKEN",
    ]);
  });

  it("reports an unset deployment LORE_INGEST_URL as a gap instead of writing an empty variable", async () => {
    delete process.env.LORE_INGEST_URL;
    const { deps, configured } = scene();

    const { attention } = await enrolRepo(deps, TARGET);

    expect(configured).toEqual(["LORE_CI_AUTH=token", "LORE_INGEST_TOKEN"]);
    expect(attention).toContain("`LORE_INGEST_URL` is not configured");
  });

  it("writes no LORE_INGEST_URL variable and reports http://localhost:3001 in attention without failing", async () => {
    process.env.LORE_INGEST_URL = "http://localhost:3001";
    const { deps, configured } = scene();

    const { attention } = await enrolRepo(deps, TARGET);

    expect({ configured, attention }).toEqual({
      configured: ["LORE_CI_AUTH=token", "LORE_INGEST_TOKEN"],
      attention: expect.stringContaining("http://localhost:3001"),
    });
  });

  it("skips a repo-owned file the branch already holds without reporting a gap", async () => {
    const { deps, commits } = scene({
      repo: {
        read: (path) =>
          Promise.resolve(path === REPO_OWNED ? "the repo's own" : null),
        defaultBranch: () => Promise.resolve("main"),
        commitFile: (branch, path) => {
          commits.push(`${branch} ${path}`);

          return Promise.resolve();
        },
      },
    });

    const { attention, committed } = await enrolRepo(deps, TARGET);

    expect({
      skipped: !committed.includes(REPO_OWNED),
      attention,
    }).toEqual({ skipped: true, attention: "" });
  });
});
