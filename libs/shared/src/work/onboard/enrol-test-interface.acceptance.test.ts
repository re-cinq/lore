import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Settings } from "../../outbound/project/settings/settings.js";
import { InMemorySettings } from "../../outbound/project/settings/settings-memory.js";
import { enrolRepo, type EnrolRepoDeps } from "./enrol-repo.js";

const TARGET = {
  repo: "re-cinq/app",
  branch: "lore/onboard/1234abcd",
  taskId: "task-1",
};

const savedEnv = {
  url: process.env.LORE_INGEST_URL,
  token: process.env.LORE_INGEST_TOKEN,
};

beforeEach(() => {
  process.env.LORE_INGEST_URL = "https://lore.example.test";
  process.env.LORE_INGEST_TOKEN = "test-ingest-token";
});

afterEach(() => {
  vi.restoreAllMocks();
  restoreEnv("LORE_INGEST_URL", savedEnv.url);
  restoreEnv("LORE_INGEST_TOKEN", savedEnv.token);
});

describe("enrolRepo test interface check", () => {
  it("logs test interface: configured and scaffolds neither test-interface file when .lore/test-commands.yml and .github/workflows/lore-tests.yml are both present", async () => {
    const logs = captureConsoleLogs();
    const { deps, committedPaths } = createEnrolHarness({
      files: {
        ".lore/test-commands.yml": [
          "list: npx vitest list",
          "run: npx vitest run {selector}",
          "coverage_format: json",
        ].join("\n"),
        ".github/workflows/lore-tests.yml": "name: Lore Tests\n",
      },
    });

    await enrolRepo(deps, TARGET);

    expect({
      configuredLogged: logs.some((line) =>
        line.includes("test interface: configured"),
      ),
      committedManifest: committedPaths.includes(".lore/test-commands.yml"),
      committedWorkflow: committedPaths.includes(
        ".github/workflows/lore-tests.yml",
      ),
    }).toEqual({
      configuredLogged: true,
      committedManifest: false,
      committedWorkflow: false,
    });
  });

  it("logs test interface: configured and scaffolds neither test-interface file when settings.test_commands and .github/workflows/lore-tests.yml are both present", async () => {
    const logs = captureConsoleLogs();
    const { deps, committedPaths } = createEnrolHarness({
      files: {
        ".github/workflows/lore-tests.yml": "name: Lore Tests\n",
      },
      repoSettings: {
        test_commands: {
          list: "npx vitest list",
          run: "npx vitest run {selector}",
          coverage_format: "json",
        },
      },
    });

    await enrolRepo(deps, TARGET);

    expect({
      configuredLogged: logs.some((line) =>
        line.includes("test interface: configured"),
      ),
      committedManifest: committedPaths.includes(".lore/test-commands.yml"),
      committedWorkflow: committedPaths.includes(
        ".github/workflows/lore-tests.yml",
      ),
    }).toEqual({
      configuredLogged: true,
      committedManifest: false,
      committedWorkflow: false,
    });
  });

  it("does not log test interface: configured when settings.test_commands is present without .github/workflows/lore-tests.yml", async () => {
    const logs = captureConsoleLogs();
    const { deps, committedPaths } = createEnrolHarness({
      files: {},
      repoSettings: {
        test_commands: {
          list: "npx vitest list",
          run: "npx vitest run {selector}",
          coverage_format: "json",
        },
      },
    });

    await enrolRepo(deps, TARGET);

    expect({
      configuredLogged: logs.some((line) =>
        line.includes("test interface: configured"),
      ),
      committedManifest: committedPaths.includes(".lore/test-commands.yml"),
      committedWorkflow: committedPaths.includes(
        ".github/workflows/lore-tests.yml",
      ),
    }).toEqual({
      configuredLogged: false,
      committedManifest: false,
      committedWorkflow: false,
    });
  });
});

describe("enrolRepo test interface check refusals", () => {
  it("does not log test interface: configured and still enrols when reading .github/workflows/lore-tests.yml fails", async () => {
    const logs = captureConsoleLogs();
    const { deps } = createEnrolHarness({
      files: {
        ".lore/test-commands.yml": "run: npx vitest run {selector}\n",
      },
    });
    const read = deps.repo.read;

    deps.repo.read = (path, ref) =>
      path === ".github/workflows/lore-tests.yml"
        ? Promise.reject(new Error("GitHub 502"))
        : read(path, ref);

    const outcome = await enrolRepo(deps, TARGET).then(
      () => "resolved",
      () => "rejected",
    );

    expect({
      outcome,
      configuredLogged: logs.some((line) =>
        line.includes("test interface: configured"),
      ),
    }).toEqual({ outcome: "resolved", configuredLogged: false });
  });

  it("does not log test interface: configured when reading the repository settings fails", async () => {
    const logs = captureConsoleLogs();
    const { deps } = createEnrolHarness({
      files: {
        ".github/workflows/lore-tests.yml": "name: Lore Tests\n",
      },
    });

    deps.settings.rawSettings = () =>
      Promise.reject(new Error("connection terminated"));

    const outcome = await enrolRepo(deps, TARGET).then(
      () => "resolved",
      () => "rejected",
    );

    expect({
      outcome,
      configuredLogged: logs.some((line) =>
        line.includes("test interface: configured"),
      ),
    }).toEqual({ outcome: "resolved", configuredLogged: false });
  });

  it("does not log test interface: configured when settings.test_commands is null and no manifest file exists", async () => {
    const logs = captureConsoleLogs();
    const { deps } = createEnrolHarness({
      files: {
        ".github/workflows/lore-tests.yml": "name: Lore Tests\n",
      },
      repoSettings: { test_commands: null },
    });

    await enrolRepo(deps, TARGET);

    expect(
      logs.some((line) => line.includes("test interface: configured")),
    ).toBe(false);
  });
});

function captureConsoleLogs(): string[] {
  const lines: string[] = [];

  vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
    lines.push(parts.map(String).join(" "));
  });

  return lines;
}

function createEnrolHarness(input: {
  files: Record<string, string>;
  repoSettings?: Record<string, unknown> | null;
}) {
  const committedPaths: string[] = [];
  const port = new InMemorySettings([
    {
      full_name: TARGET.repo,
      settings: input.repoSettings ?? null,
    },
  ]);
  const settings = new Settings(TARGET.repo, port);
  const deps: EnrolRepoDeps = {
    repo: {
      read: (path) => Promise.resolve(input.files[path] ?? null),
      defaultBranch: () => Promise.resolve("main"),
      commitFile: (_branch, path) => {
        committedPaths.push(path);

        return Promise.resolve();
      },
    },
    settings,
    ciKey: () =>
      Promise.resolve({
        token: "repo-ci-key",
        ciAuth: "token",
        workflowMoved: false,
      }),
    issues: {
      createLabels: () => Promise.resolve(),
    },
    audit: () => Promise.resolve(),
  };

  return { deps, committedPaths };
}

function restoreEnv(name: string, previous: string | undefined): void {
  if (previous === undefined) {
    delete process.env[name];

    return;
  }
  process.env[name] = previous;
}
