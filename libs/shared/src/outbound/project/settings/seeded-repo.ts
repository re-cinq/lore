import { settingJson } from "./setting-json.js";
import type { UtopiaBackfillRepo } from "./settings-port.js";
import { randomUUID } from "node:crypto";
import type { LoopPause } from "../../../domain/loops/loop-pause.js";
import type { LoopKey, LoopSwitch } from "../../../domain/loops/loop-kinds.js";
import type { SeedRepo } from "./settings-memory.js";
import type { RepoRecord, RepoRenameOutcome } from "./settings-port.js";

export function pausesOf(
  settings: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const pauses = settings?.loop_pauses;

  return typeof pauses === "object" && pauses !== null
    ? (pauses as Record<string, unknown>)
    : {};
}

/** The settings of the repo's row replaced whole, or a new row holding them. */
export function replaceRowSettings(
  repos: SeedRepo[],
  repo: string,
  settings: Record<string, unknown>,
): void {
  const row = repos.find((held) => held.full_name === repo);

  if (row) {
    row.settings = settings;

    return;
  }
  repos.push({ full_name: repo, settings });
}

/** One key of the row's settings set, every other key kept, stored as its JSON; no row, no write; a value JSON cannot hold throws first. */
export function setRowKey(
  repo: string,
  row: SeedRepo | undefined,
  { key, value }: { key: string; value: unknown },
): void {
  const stored: unknown = JSON.parse(settingJson(repo, key, value));

  if (row) {
    row.settings = { ...(row.settings ?? {}), [key]: stored };
  }
}

/** Cross-repo links are stored on both sides by name, so every list naming the old repo is pointed at the new one. */
export function repointCrossRepoLinks(
  repos: SeedRepo[],
  from: string,
  to: string,
): void {
  for (const repo of repos) {
    const links = repo.settings?.cross_repo_repos;

    if (Array.isArray(links) && links.includes(from)) {
      repo.settings = {
        ...repo.settings,
        cross_repo_repos: [
          ...new Set(links.map((link) => (link === from ? to : link))),
        ],
      };
    }
  }
}

export function renameRowInPlace(
  source: SeedRepo,
  to: string,
): RepoRenameOutcome {
  source.full_name = to;

  return "renamed";
}

export function mergeRepoRows(
  repos: SeedRepo[],
  source: SeedRepo,
  target: SeedRepo,
): RepoRenameOutcome {
  target.settings = hasSettings(target.settings)
    ? target.settings
    : source.settings;
  repos.splice(repos.indexOf(source), 1);

  return "merged";
}

function hasSettings(settings: SeedRepo["settings"]): boolean {
  return Boolean(settings) && Object.keys(settings ?? {}).length > 0;
}

export function toRepoRecord(row: SeedRepo): RepoRecord {
  return {
    ...repoIdentity(row),
    ...repoMeta(row),
    ...repoOnboarding(row),
    ...repoExtras(row),
  };
}

function repoIdentity(
  row: SeedRepo,
): Pick<RepoRecord, "id" | "owner" | "name" | "fullName"> {
  const [owner, name] = repoNameParts(row.full_name);

  return { id: row.id ?? randomUUID(), owner, name, fullName: row.full_name };
}

function repoNameParts(fullName: string): [string, string] {
  const [owner = "", name = ""] = fullName.split("/");

  return [owner, name];
}

function repoMeta(
  row: SeedRepo,
): Pick<RepoRecord, "team" | "onboardedAt" | "lastIngestedAt"> {
  return {
    team: row.team ?? null,
    onboardedAt: row.onboarded_at ?? new Date(0),
    lastIngestedAt: row.last_ingested_at ?? null,
  };
}

function repoOnboarding(
  row: SeedRepo,
): Pick<RepoRecord, "onboardingPrUrl" | "onboardingPrMerged"> {
  return {
    onboardingPrUrl: row.onboarding_pr_url ?? null,
    onboardingPrMerged: row.onboarding_pr_merged ?? false,
  };
}

function repoExtras(
  row: SeedRepo,
): Pick<RepoRecord, "settings" | "outcomeStats"> {
  return {
    settings: row.settings ?? null,
    outcomeStats: row.outcome_stats ?? null,
  };
}

const SWITCH_BLOCK: Record<Exclude<LoopKey, "review">, string> = {
  implementation: "implementation_loop",
  merge: "auto_merge",
  triage: "issue_triage",
  upkeep: "spec_upkeep",
  digest: "digest",
  tickets: "spec_tickets",
};

export function pauseRow(
  row: SeedRepo | undefined,
  key: LoopKey,
  pause: LoopPause,
): void {
  if (row) {
    row.settings = {
      ...row.settings,
      loop_pauses: { ...pausesOf(row.settings), [key]: pause },
    };
  }
}

export function resumeRow(row: SeedRepo | undefined, key: LoopKey): void {
  if (row?.settings) {
    const { [key]: _resumed, ...kept } = pausesOf(row.settings);

    row.settings = { ...row.settings, loop_pauses: kept };
  }
}

/** Flips one loop's switch, keeping the repo's other settings and the block's other keys. */
export function switchRow(row: SeedRepo | undefined, change: LoopSwitch): void {
  if (row) {
    row.settings = switchedSettings(row.settings, change);
  }
}

function switchedSettings(
  settings: SeedRepo["settings"],
  { key, enabled }: LoopSwitch,
): SeedRepo["settings"] {
  if (key === "review") {
    return { ...settings, auto_review: enabled };
  }

  const block = SWITCH_BLOCK[key];

  return {
    ...settings,
    [block]: { ...(settings?.[block] as object | undefined), enabled },
  };
}

/** The fields the Utopia sweep reads from a seeded repository. */
export function toUtopiaBackfillRepo(row: SeedRepo): UtopiaBackfillRepo {
  const base = row.settings?.utopia as { kb_id?: unknown } | null;

  return {
    repo: row.full_name,
    eligible:
      row.onboarding_pr_merged === true || typeof base?.kb_id === "string",
    lastCompletedAt: row.utopia_backfilled_at ?? null,
  };
}
