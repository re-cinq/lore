// The check a pull request gets when it changes a file of its repository's pack: the pack linter over `.lore/` at the pull request's head, published as `lore/pack`. It reads text and writes one check run; nothing of a pull request's head reaches the floor.
import type { Environment, Refusal } from "@re-cinq/floor-pipeline";
import type { CheckRunInput } from "@re-cinq/lore-shared/project/lib/github-port.js";
import { loreCheckName } from "@re-cinq/lore-shared/project/pulls/check-runs.js";
import { fetchRepoPackToLint, type PackReader } from "./fetch-pack.js";
import type { PackOverlay, ShippedCatalog } from "./pack-loader.js";
import {
  isRepoPackFile,
  repoPackOverlay,
  type RepoPackOverlay,
} from "./repo-pack-loader.js";

export interface RepoPackCheckDeps {
  /** The head commit of the pull request, or null when the repository has no such pull request. */
  headOf(repo: string, pullNumber: number): Promise<string | null>;
  /** The paths the pull request changes. */
  changedPaths(repo: string, pullNumber: number): Promise<string[]>;
  reader: PackReader;
  /** What Lore ships with the organisation pack over it. */
  below(): Promise<ShippedCatalog>;
  /** Lore's values a repository's agent file may name, so the check refuses what the sync would. */
  loreValues: Environment;
  upsertCheckRun(repo: string, input: CheckRunInput): Promise<void>;
}

export interface CheckedPull {
  repo: string;
  pullNumber: number;
}

export interface RepoPackCheckResult {
  /** `untouched`: the pull request changes no pack file and got no check. `unknown`: the repository has no such pull request. */
  status: "untouched" | "unknown" | "passed" | "failed";
  refused: Refusal[];
}

/** A pull request that changes no pack file gets no check; any other gets the whole folder linted, since one file can break another. */
export async function checkRepoPack(
  deps: RepoPackCheckDeps,
  pull: CheckedPull,
): Promise<RepoPackCheckResult> {
  const headSha = await deps.headOf(pull.repo, pull.pullNumber);

  if (headSha === null) {
    return { status: "unknown", refused: [] };
  }
  const changed = await deps.changedPaths(pull.repo, pull.pullNumber);

  return changed.some(isRepoPackFile)
    ? lintAt(deps, pull.repo, headSha)
    : { status: "untouched", refused: [] };
}

async function lintAt(
  deps: RepoPackCheckDeps,
  repo: string,
  headSha: string,
): Promise<RepoPackCheckResult> {
  const [pack, below] = await Promise.all([
    fetchRepoPackToLint(deps.reader, repo, headSha),
    deps.below(),
  ]);
  const overlay = repoPackOverlay({
    files: pack.files,
    below,
    loreValues: deps.loreValues,
  });
  const refused = byPath([...pack.refused, ...overlay.refused]);

  await deps.upsertCheckRun(repo, checkOf(headSha, overlay, refused));

  return { status: refused.length > 0 ? "failed" : "passed", refused };
}

function byPath(refused: Refusal[]): Refusal[] {
  return refused.sort((left, right) => left.path.localeCompare(right.path));
}

function checkOf(
  headSha: string,
  overlay: RepoPackOverlay,
  refused: Refusal[],
): CheckRunInput {
  return {
    headSha,
    name: loreCheckName("pack"),
    title: "Lore pack",
    status: "completed",
    conclusion: refused.length > 0 ? "failure" : "success",
    summary: refused.length > 0 ? refusals(refused) : accepted(overlay),
  };
}

function refusals(refused: Refusal[]): string {
  return [
    `Lore refuses ${counted(refused.length, "file")} of \`.lore/\` at this commit. A refused file is skipped when the pull request merges.`,
    "",
    ...refused.map(({ path, reason }) => `- \`${path}\`: ${reason}`),
  ].join("\n");
}

function accepted(overlay: RepoPackOverlay): string {
  const held = [
    counted(overlay.agents.size, "agent"),
    counted(overlay.skills.size, "skill"),
    counted(overlay.pipelines.length, "line"),
  ];

  return `Lore accepts every file of \`.lore/\` at this commit: ${held.join(", ")}.`;
}

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** The layers a repository's pack sits on: what Lore ships, with the organisation pack's lines, agents and skills over it; `null` is an install with no organisation pack. */
export function layersBelow(
  shipped: ShippedCatalog,
  organisation: PackOverlay | null,
): ShippedCatalog {
  if (!organisation) {
    return shipped;
  }
  const agents = [...organisation.agents].map(
    ([name, agent]) => [name, agent.settings] as const,
  );
  const skills = [...organisation.skills].map(
    ([name, skill]) => [name, skill.skill] as const,
  );

  return {
    pipelines: [...new Set([...shipped.pipelines, ...organisation.lineIds])],
    agents: new Map([...shipped.agents, ...agents]),
    skills: new Map([...shipped.skills, ...skills]),
  };
}
