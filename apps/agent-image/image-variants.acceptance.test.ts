import { test, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

interface VariantBuildEntry {
  jobName: string;
  uses: string;
  packagesPermission: string;
  imageName: string;
  dockerfile: string;
  context: string;
  target: string;
  buildArgs: string;
  searchableText: string;
}

const REPO_ROOT = join(__dirname, "..", "..");

test("builds the Node execution image variant with gh and Node.js toolchain", () => {
  const variantBuild = findVariantBuild(
    /(?:^|[^a-z])node(?:js|\d+)?(?:[^a-z]|$)/i,
  );

  expect(variantBuild).toMatchObject({
    uses: "./.github/workflows/_build-image.yml",
    packagesPermission: "write",
    imageName: expect.stringMatching(/^re-cinq\/lore-agent/),
    dockerfile: "apps/agent-image/Dockerfile",
    target: "node",
  });

  if (!variantBuild) {
    return;
  }

  const imageTag = buildVariantImage("node", variantBuild);
  const baseOutput = runInImage(imageTag, "gh --version");

  expect(baseOutput).toMatch(/gh version/i);

  const toolchainOutput = runInImage(
    imageTag,
    "node --version && npm --version",
  );

  expect(toolchainOutput).toMatch(/v\d+\.\d+/);
}, 180000);

test("builds the Python execution image variant with gh and Python toolchain", () => {
  const variantBuild = findVariantBuild(
    /(?:^|[^a-z])python(?:\d+)?(?:[^a-z]|$)/i,
  );

  expect(variantBuild).toMatchObject({
    uses: "./.github/workflows/_build-image.yml",
    packagesPermission: "write",
    imageName: expect.stringMatching(/^re-cinq\/lore-agent/),
    dockerfile: "apps/agent-image/Dockerfile",
    target: "python",
  });

  if (!variantBuild) {
    return;
  }

  const imageTag = buildVariantImage("python", variantBuild);
  const baseOutput = runInImage(imageTag, "gh --version");

  expect(baseOutput).toMatch(/gh version/i);

  const toolchainOutput = runInImage(
    imageTag,
    "python3 --version && python3 -m pip --version",
  );

  expect(toolchainOutput).toMatch(/Python 3\.\d+/);
}, 180000);

test("builds the Go execution image variant with gh and Go toolchain", () => {
  const variantBuild = findVariantBuild(/(?:^|[^a-z])go(?:lang)?(?:[^a-z]|$)/i);

  expect(variantBuild).toMatchObject({
    uses: "./.github/workflows/_build-image.yml",
    packagesPermission: "write",
    imageName: expect.stringMatching(/^re-cinq\/lore-agent/),
    dockerfile: "apps/agent-image/Dockerfile",
    target: "go",
  });

  if (!variantBuild) {
    return;
  }

  const imageTag = buildVariantImage("go", variantBuild);
  const baseOutput = runInImage(imageTag, "gh --version");

  expect(baseOutput).toMatch(/gh version/i);

  const toolchainOutput = runInImage(imageTag, "go version");

  expect(toolchainOutput).toMatch(/go version go\d+\.\d+/);
}, 180000);

test("builds the base agent image without a target, keeping gh and the Java toolchain", () => {
  const imageTag = "test-agent-image-base";

  execFileSync(
    "docker",
    [
      "build",
      "-t",
      imageTag,
      "-f",
      "apps/agent-image/Dockerfile",
      "apps/agent-image",
    ],
    { cwd: REPO_ROOT, stdio: "pipe" },
  );

  expect(runInImage(imageTag, "gh --version")).toMatch(/gh version/i);
  expect(runInImage(imageTag, "java -version 2>&1")).toMatch(/version/i);
  expect(
    runInImage(
      imageTag,
      "command -v go || python3 -m pip --version >/dev/null 2>&1 || echo base-only",
    ).trim(),
  ).toBe("base-only");
}, 180000);

test("publishes only platform-owned lore-agent images from the agent Dockerfile with no operator-supplied image inputs", () => {
  const workflowPath = join(
    REPO_ROOT,
    ".github",
    "workflows",
    "build-agent-image.yml",
  );
  const parsed = parse(readFileSync(workflowPath, "utf-8")) as {
    on?: { workflow_dispatch?: unknown };
    jobs?: Record<string, Record<string, unknown>>;
  };

  expect(parsed.on?.workflow_dispatch ?? null).toBeNull();

  const builds = expandJobs(parsed.jobs ?? {}).filter((entry) => entry.uses);

  expect(
    builds.map(({ uses, imageName, dockerfile, target }) => ({
      uses,
      imageName,
      dockerfile,
      target,
    })),
  ).toEqual([
    {
      uses: "./.github/workflows/_build-image.yml",
      imageName: "re-cinq/lore-agent",
      dockerfile: "apps/agent-image/Dockerfile",
      target: "",
    },
    {
      uses: "./.github/workflows/_build-image.yml",
      imageName: "re-cinq/lore-agent-node",
      dockerfile: "apps/agent-image/Dockerfile",
      target: "node",
    },
    {
      uses: "./.github/workflows/_build-image.yml",
      imageName: "re-cinq/lore-agent-python",
      dockerfile: "apps/agent-image/Dockerfile",
      target: "python",
    },
    {
      uses: "./.github/workflows/_build-image.yml",
      imageName: "re-cinq/lore-agent-go",
      dockerfile: "apps/agent-image/Dockerfile",
      target: "go",
    },
  ]);
});

function findVariantBuild(pattern: RegExp): VariantBuildEntry | undefined {
  const workflowPath = join(
    REPO_ROOT,
    ".github",
    "workflows",
    "build-agent-image.yml",
  );
  const parsed = parse(readFileSync(workflowPath, "utf-8")) as {
    jobs?: Record<string, Record<string, unknown>>;
  };
  const entries = expandJobs(parsed.jobs ?? {});

  return entries.find(
    (entry) => !isBaseAgentBuild(entry) && pattern.test(entry.searchableText),
  );
}

function isBaseAgentBuild(entry: VariantBuildEntry): boolean {
  return (
    entry.jobName === "build" &&
    entry.imageName === "re-cinq/lore-agent" &&
    entry.dockerfile === "apps/agent-image/Dockerfile" &&
    !entry.target &&
    !entry.buildArgs
  );
}

function expandJobs(
  jobs: Record<string, Record<string, unknown>>,
): VariantBuildEntry[] {
  return Object.entries(jobs).flatMap(([jobName, job]) =>
    expandJob(jobName, job),
  );
}

function expandJob(
  jobName: string,
  job: Record<string, unknown>,
): VariantBuildEntry[] {
  const strategy = job.strategy as
    { matrix?: Record<string, unknown> } | undefined;

  if (!strategy?.matrix) {
    return [toBuildEntry(jobName, job, {})];
  }

  const rows = expandMatrix(strategy.matrix);

  return rows.map((row) => toBuildEntry(jobName, job, row));
}

function expandMatrix(
  matrix: Record<string, unknown>,
): Array<Record<string, string>> {
  const axes = Object.entries(matrix).filter(
    ([key, axisValue]) =>
      key !== "include" && key !== "exclude" && Array.isArray(axisValue),
  );
  const baseRows = axes.reduce<Array<Record<string, string>>>(
    (rows, [axisKey, axisValues]) =>
      combineAxis(rows, axisKey, axisValues as unknown[]),
    [{}],
  );
  const includeRows = Array.isArray(matrix.include)
    ? (matrix.include as Array<Record<string, unknown>>).map(stringifyRow)
    : [];

  if (axes.length === 0) {
    return includeRows;
  }

  return [...baseRows, ...includeRows];
}

function combineAxis(
  rows: Array<Record<string, string>>,
  axisKey: string,
  axisValues: unknown[],
): Array<Record<string, string>> {
  return rows.flatMap((row) =>
    axisValues.map((axisValue) => ({ ...row, [axisKey]: String(axisValue) })),
  );
}

function stringifyRow(row: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(row).map(([key, entryValue]) => [key, String(entryValue)]),
  );
}

function toBuildEntry(
  jobName: string,
  job: Record<string, unknown>,
  matrixRow: Record<string, string>,
): VariantBuildEntry {
  const withInputs = (job.with ?? {}) as Record<string, unknown>;
  const permissions = (job.permissions ?? {}) as Record<string, unknown>;
  const extraInputs = Object.entries(withInputs)
    .filter(([key]) => key !== "smoke_command")
    .map(([, inputVal]) => interpolateMatrix(inputVal, matrixRow));

  return {
    jobName,
    uses: typeof job.uses === "string" ? job.uses : "",
    packagesPermission:
      typeof permissions.packages === "string" ? permissions.packages : "",
    imageName: interpolateMatrix(withInputs.image_name, matrixRow),
    dockerfile: interpolateMatrix(withInputs.dockerfile, matrixRow),
    context: interpolateMatrix(withInputs.context, matrixRow) || ".",
    target: interpolateMatrix(withInputs.target, matrixRow),
    buildArgs: interpolateMatrix(withInputs.build_args, matrixRow),
    searchableText: [
      jobName,
      ...extraInputs,
      ...Object.entries(matrixRow).flat(),
    ].join(" "),
  };
}

function interpolateMatrix(
  rawInput: unknown,
  matrixRow: Record<string, string>,
): string {
  if (typeof rawInput !== "string") {
    return "";
  }

  return rawInput.replace(
    /\$\{\{\s*matrix\.([a-zA-Z0-9_]+)\s*\}\}/g,
    (_, key: string) => matrixRow[key] ?? "",
  );
}

function buildVariantImage(
  variant: string,
  variantBuild: VariantBuildEntry,
): string {
  const imageTag = `test-agent-image-${variant}`;
  const dockerArgs = ["build", "-t", imageTag, "-f", variantBuild.dockerfile];

  if (variantBuild.target) {
    dockerArgs.push("--target", variantBuild.target);
  }

  for (const buildArg of parseBuildArgs(variantBuild.buildArgs)) {
    dockerArgs.push("--build-arg", buildArg);
  }

  dockerArgs.push(variantBuild.context);
  execFileSync("docker", dockerArgs, { cwd: REPO_ROOT, stdio: "ignore" });

  return imageTag;
}

function parseBuildArgs(rawBuildArgs: string): string[] {
  if (!rawBuildArgs) {
    return [];
  }

  return rawBuildArgs
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function runInImage(imageTag: string, command: string): string {
  return execFileSync(
    "docker",
    ["run", "--rm", imageTag, "sh", "-c", command],
    {
      encoding: "utf-8",
    },
  );
}
