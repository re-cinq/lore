/** The cron emitters, single-sourced: the stations service emits them and answers every one. */

export interface CronEmitter {
  name: string;
  schedule: string;
  /** Why this emitter exists — kept next to the schedule so intent survives edits. */
  note?: string;
  /** Alias of `note`: why the emitter exists. */
  reason?: string;
}

export const CRON_EMITTERS: CronEmitter[] = [
  { name: "merge_check", schedule: "*/1 * * * *" },
  {
    name: "implementation_loop",
    schedule: "*/5 * * * *",
    note: "safety net for the backlog loop driver; the terminal hook re-emits it per repo for gapless re-arm",
  },
  {
    name: "pr_ready_check",
    schedule: "*/2 * * * *",
    note: "resume implementation-loop runs parked at await-pr once the PR is green and thread-clean",
  },
  {
    name: "loop_reap",
    schedule: "*/15 * * * *",
    note: "fail an implementation-loop task stuck running with no floor run at all — a dispatch that crashed before ever asking the floor (specs/implementation-loop FR18)",
  },
  {
    name: "telemetry_prune",
    schedule: "43 3 * * *",
    note: "14-day reap of agent_run_events + pod_log_chunks; the ADR-037 window existed with no caller until pod_log_chunks needed one too",
  },
  {
    name: "pr_blocked_reasons_prune",
    schedule: "53 3 * * *",
    note: "30-day purge of pipeline.pr_blocked_reasons rows whose PR merged or closed (specs/protected-branch-merge)",
  },
  {
    name: "events_prune",
    schedule: "0 * * * *",
    note: "hourly housekeeping of handled event rows",
  },
  {
    name: "daily_digest",
    schedule: "*/15 * * * *",
    note: "coarse tick; each repo's time, days and timezone live in settings.digest, the watermark in lore.digest_posts; one run per Slack channel (ADR-019 amendment 2026-09-25)",
  },
  {
    name: "spec_upkeep",
    schedule: "0 10 * * 1",
    note: "one spec-upkeep run per onboarded repo on the external floor, started by the stations service; it replaced the spec_drift and spec_coverage_backfill fan-outs",
  },
  {
    name: "changelog",
    schedule: "0 6 * * 1",
    note: "one weekly-changelog run on the external floor per onboarded repo for the ISO week (UTC) that just ended; its row in lore.changelog_weeks is what the repo's Changelog tab reads (specs/repo-changelog)",
  },
  {
    name: "rework_after_merge",
    schedule: "0 5 * * 1",
    note: "weekly sweep counting merged fix pull requests that touch files of a change merged within the 14 days before, on lore_rework_after_merge_total",
  },
  {
    name: "release",
    schedule: "*/15 * * * *",
    note: "coarse tick; each repo's days, time and timezone live in settings.release, the last attempt in lore.release_schedule_attempts; one release run on the external floor per repo that is due (specs/scheduled-releases)",
  },
  {
    name: "auto_merge",
    schedule: "*/5 * * * *",
    note: "starts one auto-merge floor run per open pull request code review has passed, in each repo whose auto-merge loop is on, three per repo per tick (specs/protected-branch-merge)",
  },
  {
    name: "issue_triage",
    schedule: "*/2 * * * *",
    note: "batch sweep that starts one issue-triage floor run per qualifying triage: needs-triage issue per repo, oldest first, up to the per-repo concurrency cap (specs/issue-triage FR9)",
  },
  {
    name: "webhook_ensure",
    schedule: "0 3 * * 1",
    note: "every onboarded repo's GitHub webhook pointed at Lore with every required event again, Mondays, so a repo onboarded before an event was required (check_suite, 2026-10-23) still delivers it (specs/external-floor FR12.19c)",
  },
  {
    name: "reconcile_repos",
    schedule: "17 * * * *",
    reason:
      "hourly reconciliation of every onboarded repo: its webhook secret and LORE_CI_AUTH variable, which lore-api refuses 503 until LORE_REPOSITORY_MOVES is true, and the pull request that updates a missing or stale Lore workflow, which is opened whatever that switch says (specs/machine-callers-own-credentials FR-241, FR-242, FR-673)",
  },
  {
    name: "pack_sync",
    schedule: "*/15 * * * *",
    note: "the client's pack repo applied again every 15 minutes, so a push whose webhook never arrived still reaches the install (specs/client-packs FR-003)",
  },
  {
    name: "utopia_backfill",
    schedule: "30 2 * * 0",
    note: "every onboarded repo's specs and ADRs mirrored into Utopia again, one repo at a time, Sundays, so a missed ingest mirror heals within the week (specs/utopia-graph-mirror FR7.7)",
  },
];

/** The `cron.<name>.tick` event names these emitters produce (the registry must cover each). */
export function cronTickEventNames(): string[] {
  return CRON_EMITTERS.map((e) => `cron.${e.name}.tick`);
}
