// Test-interface plumbing for lore_list_tests/lore_run_test: executionRefusal gates to a local sandbox only (see specs/project-test-interface/contracts/test-commands.md).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import {
  resolveTestCommandManifest,
  type TestCommandManifest,
} from "@re-cinq/lore-shared/test-command-manifest.js";
import { executionRefusal } from "@re-cinq/lore-shared/project/lib/trust.js";
import {
  type TestDescriptor,
  type RunResult,
  type CoveredChunk,
} from "@re-cinq/lore-shared/test-report.js";
import { proxyGetApi } from "@re-cinq/lore-server-core/proxy.js";
import { detectCurrentRepo } from "@re-cinq/lore-server-core/features/repo/repo-detect.js";

// Relocated to @re-cinq/lore-shared (project/lib/trust.ts); re-exported here for back-compat with existing importers.
export { executionRefusal };

const NO_MANIFEST = "No test-command manifest declared for this repo.";
const NO_LIST_COMMAND =
  "This test-command manifest entry has no 'list' command; it runs whole and cannot enumerate tests.";

export function stripPathPrefix(file: string, prefix: string): string {
  if (prefix && file.startsWith(prefix)) {
    return file.slice(prefix.length);
  }

  return file;
}

export function stripDescriptorPaths(
  descriptors: TestDescriptor[],
  prefix: string,
): TestDescriptor[] {
  return descriptors.map((descriptor) => ({
    ...descriptor,
    file: stripPathPrefix(descriptor.file, prefix),
  }));
}

export function stripCoveredPaths(
  result: RunResult,
  prefix: string,
): RunResult {
  return {
    ...result,
    covered:
      result.covered?.map((chunk: CoveredChunk) => ({
        ...chunk,
        file: stripPathPrefix(chunk.file, prefix),
      })) ?? null,
  };
}

// runTestsList/runTestsRun/parseCommandJson are single-sourced in shared (also backing the ExecTestRunner adapter); imported for local use + re-exported for existing importers.
import {
  runTestsList,
  runTestsRun,
  parseCommandJson,
} from "@re-cinq/lore-shared/project/test-runner/test-runner-exec.js";

export { runTestsList, runTestsRun, parseCommandJson };

type Manifests = TestCommandManifest | TestCommandManifest[] | null;
type ListableManifest = TestCommandManifest & { list: string };

export async function listTestsTool(
  env: NodeJS.ProcessEnv,
  manifests: Manifests,
  cwd: string,
): Promise<string> {
  return withManifestEntries(env, manifests, (entries) =>
    listEntries(entries, cwd),
  );
}

export async function runTestTool(
  env: NodeJS.ProcessEnv,
  manifests: Manifests,
  selector: string,
  cwd: string,
): Promise<string> {
  return withManifestEntries(env, manifests, (entries) =>
    runManifestEntry(entryForSelector(entries, selector), selector, cwd),
  );
}

async function withManifestEntries(
  env: NodeJS.ProcessEnv,
  manifests: Manifests,
  action: (entries: TestCommandManifest[]) => Promise<string>,
): Promise<string> {
  const refusal = executionRefusal(env);

  if (refusal) {
    return refusal;
  }

  const entries = asEntries(manifests);

  if (entries.length === 0) {
    return NO_MANIFEST;
  }

  return action(entries);
}

async function listEntries(
  entries: TestCommandManifest[],
  cwd: string,
): Promise<string> {
  const listable = entries.filter(hasListCommand);

  if (listable.length === 0) {
    return NO_LIST_COMMAND;
  }

  const descriptors: TestDescriptor[] = [];

  for (const entry of listable) {
    const listed = await runTestsList(entry.list, resolveCwd(entry, cwd));

    descriptors.push(...stripDescriptorPaths(listed, entry.path_prefix_strip));
  }

  return JSON.stringify(descriptors);
}

function hasListCommand(entry: TestCommandManifest): entry is ListableManifest {
  return Boolean(entry.list);
}

async function runManifestEntry(
  manifest: TestCommandManifest,
  selector: string,
  cwd: string,
): Promise<string> {
  const result = await runTestsRun(
    manifest.run,
    selector,
    resolveCwd(manifest, cwd),
  );

  return JSON.stringify(stripCoveredPaths(result, manifest.path_prefix_strip));
}

// The entry owning a selector is the one whose cwd prefixes it; a selector no cwd claims belongs to the first entry.
function entryForSelector(
  entries: TestCommandManifest[],
  selector: string,
): TestCommandManifest {
  const owner = entries.find((entry) => {
    const dir = (entry.cwd || ".").replace(/^\.\//, "").replace(/\/$/, "");

    return dir !== "." && selector.startsWith(`${dir}/`);
  });

  return owner ?? entries[0];
}

function asEntries(manifests: Manifests): TestCommandManifest[] {
  if (!manifests) {
    return [];
  }

  return Array.isArray(manifests) ? manifests : [manifests];
}

function resolveCwd(manifest: TestCommandManifest, cwd: string): string {
  return join(cwd, manifest.cwd || ".");
}

export function loadTestCommandManifest(
  repoRoot: string,
): TestCommandManifest | null {
  const manifestPath = join(repoRoot, ".lore", "test-commands.yml");

  if (!existsSync(manifestPath)) {
    return null;
  }

  const parsed = parse(readFileSync(manifestPath, "utf-8"));
  const resolved = resolveTestCommandManifest({ file: parsed });

  return resolved?.[0] ?? null;
}

/** Every manifest entry for a checkout: `lore.repos.settings.test_commands` wins over `.lore/test-commands.yml`, and a polyglot list keeps all its entries. */
export async function loadTestCommandManifests(
  repoRoot: string,
): Promise<TestCommandManifest[] | null> {
  const manifestPath = join(repoRoot, ".lore", "test-commands.yml");
  const file = existsSync(manifestPath)
    ? parse(readFileSync(manifestPath, "utf-8"))
    : undefined;

  return resolveTestCommandManifest({
    settings: await settingsTestCommands(),
    file,
  });
}

async function settingsTestCommands(): Promise<unknown> {
  const repo = detectCurrentRepo();

  if (!repo) {
    return undefined;
  }

  const result = await proxyGetApi(`/api/repos/${repo}`);

  if (!result.ok) {
    return undefined;
  }

  try {
    const body = JSON.parse(result.body) as {
      settings?: { test_commands?: unknown };
    };

    return body.settings?.test_commands ?? undefined;
  } catch {
    return undefined;
  }
}
