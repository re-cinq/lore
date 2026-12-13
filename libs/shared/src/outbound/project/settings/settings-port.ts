import { REPO_COLUMNS, type Repo } from "../../../domain/models/repo.js";
import type { LoopKey, LoopSwitch } from "../../../domain/loops/loop-kinds.js";
import type { LoopPause } from "../../../domain/loops/loop-pause.js";
import type { RepoSettings } from "../../../domain/models/repo-settings.js";
import type { KnowledgeMoveCount, KnowledgeMoveOptions } from "./repo-move.js";

/** One lore.repos column per named field, typed off the model. */
type RepoColumn<K extends keyof Repo> = {
  [F in K as (typeof REPO_COLUMNS)[F]]: Repo[F];
};

/** An onboarded repo (onboarding_pr_merged = true) and its last reindex stamp. */
export interface OnboardedRepo {
  full_name: string;
  last_ingested_at: Date | null;
}

/** An onboarded repo with its raw settings JSONB, for a sweep that decides per repo from settings alone (the daily digest's due check). */
export interface OnboardedRepoSettings {
  full_name: string;
  settings: RepoSettings | null;
}

/** An active repository considered by the weekly Utopia backfill. */
export interface UtopiaBackfillRepo {
  repo: string;
  eligible: boolean;
  lastCompletedAt: Date | null;
}

/** One lore.repos row; shape = Repo model, declared once beside its columns rather than restated here (where it drifted into a Date|string union). */
export type RepoRecord = Repo;

/** A repo whose onboarding PR is open and unmerged (the merge-check poll set); onboarding_pr_url is never null here — the query filters it IS NOT NULL. */
export type PendingOnboardingRepo = RepoColumn<"id" | "fullName"> & {
  onboarding_pr_url: string;
};

/** A repo onboarded with no onboarding PR url on record, so the merged `lore/onboard/` pull request is still to be found. */
export type UnlinkedOnboardingRepo = RepoColumn<"id" | "fullName"> & {
  onboarded_at: string;
};

/** What renaming a repo's row did: moved it in place, folded it into a row already carrying the new name, or found no row under the old name. */
export type RepoRenameOutcome = "renamed" | "merged" | "absent";

import type { WorkflowState } from "../lib/platform-github-repo-config.js";

export type { WorkflowState };

/** Repo settings port: org settings, repo config writes and the raw lore.repos record ops. */
export interface SettingsPort {
  /** An org-wide setting (`lore.settings`) by key; null when unset. */
  orgSetting(key: string): Promise<string | null>;
  setRepoVariable(repo: string, name: string, value: string): Promise<void>;
  setRepoSecret(repo: string, name: string, value: string): Promise<void>;
  /** Deletes a repository's Actions secret; one that is already gone is a success. */
  deleteRepoSecret(repo: string, name: string): Promise<void>;
  /** A repo's Actions workflow by file name (`lore-ingest.yml`): `disabled` for any GitHub state but `active`, `missing` on a 404. */
  workflowState(repo: string, file: string): Promise<WorkflowState>;
  enableWorkflow(repo: string, file: string): Promise<void>;
  /** Rejects with GitHub's message (422) for a workflow without a `workflow_dispatch` trigger. */
  dispatchWorkflow(repo: string, file: string, ref: string): Promise<void>;

  // ── raw lore.repos record ops (relocated from Floor inline SQL) ──
  /** Whole lore.repos row, or null — exists because five web-ui pages each SELECTed a different column subset; prefer rawSettings/team when that's genuinely all you need. */
  record(repo: string): Promise<RepoRecord | null>;
  /** The raw settings JSONB for a repo, or null when there is no row / no settings. */
  rawSettings(repo: string): Promise<Record<string, unknown> | null>;
  /** The private repo whose `public_mirror` is `name`, compared without regard to case, or null when no repo names it. */
  mirrorOwner(name: string): Promise<string | null>;
  /** Overwrite the settings JSONB for a repo. A writer that read the settings before a change made since puts the old value back (`utopia.edge_relations` among them, specs/utopia-graph-mirror FR22.1): one that changes a single key sets it with {@link setSetting}. */
  updateSettings(
    repo: string,
    settings: Record<string, unknown>,
  ): Promise<void>;
  /** Sets one top-level key of the repo's settings JSONB and leaves every other key as stored, so a change another writer made since this one read the settings stays; a repo with no row is left without one. A value JSON cannot hold, such as `undefined` or a function, throws before anything is written. */
  setSetting(repo: string, key: string, value: unknown): Promise<void>;
  /** Flips one loop's switch, merging into the repo's other settings and the block's other keys. */
  switchLoop(repo: string, change: LoopSwitch): Promise<void>;
  /** Holds one loop without touching its switch (`settings.loop_pauses.<key>`), replacing any pause it had; the repo's other settings are merged, never overwritten. */
  pauseLoop(repo: string, key: LoopKey, pause: LoopPause): Promise<void>;
  /** Forgets one loop's pause. */
  resumeLoop(repo: string, key: LoopKey): Promise<void>;
  /** The repo's team (schema) name, or null. */
  team(repo: string): Promise<string | null>;
  /** The first repo full_name mapped to a team (schema), or null. */
  repoForTeam(team: string): Promise<string | null>;
  /** All onboarded repos with their last reindex stamp (the reindex scan set). */
  onboardedRepos(): Promise<OnboardedRepo[]>;
  /** Active non-mirror repositories, including exclusions so the Utopia sweep can explain them. */
  utopiaBackfillRepos(): Promise<UtopiaBackfillRepo[]>;
  /** Every onboarded repo with its settings in one read, so a 15-minute tick costs one query, not one per repo. */
  onboardedRepoSettings(): Promise<OnboardedRepoSettings[]>;
  /** True when the repo's onboarding PR has merged (gap-detect's per-repo guard). */
  isOnboarded(repo: string): Promise<boolean>;
  /** Every repo Lore has a row for, onboarded or not. The implementation loop walks these, so a repo that switched the loop on before its onboarding merged is reported rather than never looked at. */
  allRepos(): Promise<string[]>;
  /** Stamp `last_ingested_at = now()` after a reindex pass. */
  markIngested(repo: string): Promise<void>;
  /** Repos with an open, unmerged onboarding PR (merge-check polls these). */
  pendingOnboardingRepos(): Promise<PendingOnboardingRepo[]>;
  /** Mark a repo's onboarding PR merged (+ stamp last_ingested_at), keyed by row id. */
  markOnboardingMergedById(id: string): Promise<void>;
  /** Repos onboarded with no onboarding PR url and no merge on record. */
  unlinkedOnboardingRepos(): Promise<UnlinkedOnboardingRepo[]>;
  /** Record the merged onboarding PR url and mark it merged, keyed by row id. */
  recordOnboardingMerged(id: string, url: string): Promise<void>;
  /** Forgets a repo's onboarding PR url (by row id) when that PR closed without merging — a stale non-null url would block the onboard guard forever. */
  clearOnboardingPrUrl(id: string): Promise<void>;
  /** Set the onboarding PR url for a repo. Throws, naming a rename, when no row holds the name: an onboarding run keeps the name it was started on, and a rename moves the row from under it (#4341). */
  setOnboardingPrUrl(repo: string, url: string): Promise<void>;
  /** Follows a GitHub rename (#2040): the row under `from` takes the name `to`, or, when onboarding already created a `to` row, hands it the agent definitions it lacks and is deleted. */
  renameRepo(from: string, to: string): Promise<RepoRenameOutcome>;
  /** Moves what Lore stored under a public mirror's name to its private repo, in one transaction; a dry run reports the same counts and changes nothing. */
  moveKnowledge(
    mirror: string,
    privateRepo: string,
    options: KnowledgeMoveOptions,
  ): Promise<KnowledgeMoveCount[]>;
  /** Folds the mirror's repo row into the private repo's, which keeps every setting it has, and deletes the mirror's row. */
  absorbMirrorRow(mirror: string, privateRepo: string): Promise<void>;
  /** Increment the repo's outcome_stats (merged_count, total_files_changed, total_hours_to_merge). */
  bumpOutcomeStats(
    repo: string,
    filesChanged: number,
    hoursToMerge: number,
  ): Promise<void>;
}
