---
title: Scheduled jobs
description: Every recurring job Lore runs, its schedule in UTC, what it does and how it is started, and how to run one by hand.
sidebar:
  order: 3
---

This page lists every job Lore runs on a schedule. It is for contributors who change a job or need to know why something happened at a given time. All schedules are in UTC and every job runs in the stations service (`apps/stations`, namespace `lore-stations`).

## Two ways a job is started

| Started by | How it works | Declared in |
| --- | --- | --- |
| A tick | The stations service writes a `cron.<name>.tick` event to `pipeline.events` on its schedule, claims its own delivery and runs the sweep that subscribes to that event | the schedule in [`cron-emitters.ts`](https://github.com/re-cinq/lore/blob/main/libs/shared/src/work/scheduler/cron-emitters.ts), the subscription in the sweep's `apps/stations/src/work/<name>/manifest.ts` |
| A courier | A Kubernetes CronJob posts `POST /api/stations/<name>` to the stations service with `LORE_STATION_TOKEN` and exits | `courierJobs` in [`stations-helm/values.yaml`](https://github.com/re-cinq/lore/blob/main/deploy/chart/charts/stations-helm/values.yaml) |

A tick's delivery goes through the event bus, so it is retried with backoff and dead-lettered like any event. A courier job relies on the CronJob's own retries. Many sweeps start a run of an assembly line on [the floor](https://re-cinq.github.io/floor/start/what-is-floor/) and return. The run's work then happens there.

## Jobs started by a tick

| Schedule | Event | Sweep | What it does |
| --- | --- | --- | --- |
| every minute | `cron.merge_check.tick` | `merge-check` | Settles tasks whose pull request merged or closed, and starts the `merge` line for a merged one |
| every 2 minutes | `cron.pr_ready_check.tick` | `pr-ready-check` | Reads CI and review state for runs waiting on their pull request, and answers the waiting station |
| every 2 minutes | `cron.issue_triage.tick` | `issue-triage-tick` | Starts one issue-triage run per qualifying `needs-triage` issue, oldest first, up to each repository's concurrency cap |
| every 5 minutes | `cron.implementation_loop.tick` | `loop-tick` | Picks each enabled repository's next backlog ticket and starts its implementation-loop run |
| every 5 minutes | `cron.auto_merge.tick` | `auto-merge-tick` | Starts one auto-merge run per open pull request that passed code review, in each repository whose auto-merge loop is on, three per repository per tick |
| every 15 minutes | `cron.loop_reap.tick` | `loop-reap` | Fails an implementation-loop task stuck running with no floor run, and requeues or blocks its ticket |
| every 15 minutes | `cron.daily_digest.tick` | `digest-tick` | Starts one daily-digest run per Slack channel whose configured time has come |
| every 15 minutes | `cron.release.tick` | `release-tick` | Starts one release run per repository whose release schedule is due, and runs the public-mirror sync (`mirror-sync-tick`) |
| every 15 minutes | `cron.pack_sync.tick` | `pack-sync-tick` | Applies the client pack repository, and each onboarded repository's `.lore/` folder, again, so a push whose webhook never arrived still reaches the install |
| hourly, at :00 | `cron.events_prune.tick` | `bus-prune` | Deletes handled event deliveries after 7 days, agent run events after 14 days and agent transcripts after `LORE_AGENT_RUN_TURN_RETENTION_DAYS` (30 by default), and reports orphaned events and dead letters |
| hourly, at :17 | `cron.reconcile_repos.tick` | `reconcile-repos` | Moves each onboarded repository's webhook secret and CI auth variable through lore-api, and opens the pull request that updates a missing or stale Lore workflow |
| daily, 03:43 | `cron.telemetry_prune.tick` | `telemetry-prune` | Deletes agent run events and pod log chunks older than 14 days |
| daily, 03:53 | `cron.pr_blocked_reasons_prune.tick` | `pr-blocked-reasons-prune` | Deletes blocked-reason rows whose pull request closed more than 30 days ago |
| Mondays, 03:00 | `cron.webhook_ensure.tick` | `webhook-ensure-tick` | Points every onboarded repository's GitHub webhook at Lore with every event Lore requires |
| Mondays, 05:00 | `cron.rework_after_merge.tick` | `rework-after-merge-tick` | Counts merged fix pull requests that touch files of a change merged in the 14 days before, on `lore_rework_after_merge_total` |
| Mondays, 06:00 | `cron.changelog.tick` | `changelog-tick` | Starts one weekly-changelog run per onboarded repository for the week that just ended |
| Mondays, 10:00 | `cron.spec_upkeep.tick` | `spec-upkeep-tick` | Starts one spec-upkeep run per onboarded repository: it fixes drifted specs, adds missing test links and opens one pull request |
| Sundays, 02:30 | `cron.utopia_backfill.tick` | `utopia-backfill-tick` | Catches up the Utopia knowledge base of each repository, one at a time (see [Utopia sync](/lore/contribute/utopia-sync/#the-weekly-backfill)) |

Each sweep's delivery is held for 10 minutes before the bus hands it out again. Two sweeps hold theirs longer because one pass can run for hours: `reconcile-repos` and `utopia-backfill-tick`, which holds its delivery for 12 hours.

## Jobs started by a courier

| Schedule | Station | What it does |
| --- | --- | --- |
| hourly, at :00 | `memory-ttl` | Deletes memories whose TTL has passed |
| daily, 05:00 | `importance-decay` | Scores memories, evicts the lowest-scoring ones above the per-agent cap, and marks unretrieved facts stale |
| daily, 05:30 | `consolidation` | Groups the week's facts by repository and stores the patterns a model finds in them |
| daily, 07:00 | `anthropic-cost-sync` | Imports the Anthropic daily cost report |
| daily, 08:00 | `gcp-cost-sync` | Imports the GCP daily billing report from the Cloud Billing BigQuery export. Rendered only when the chart value `gcpProject` is set |
| daily, 08:30 | `azure-cost-sync` | Imports the Azure daily cost report from Cost Management. It skips until the Azure cost settings are set, and the `lore-install` chart leaves it out through `skipCourierJobs` |

A courier job named in the stations chart's `skipCourierJobs` list is not rendered.

## Stations with no schedule

| Station | Started by |
| --- | --- |
| `blocked-reason` | GitHub events on a pull request (opened, pushed, reviewed, closed, a finished check suite, a push to the default branch), to record and comment why a Lore pull request is not merging yet |
| `ingest-secret-repair` | only by hand: writes the ingest secret and URL lore-api accepts into every onboarded repository again |
| `mirror-sync-tick` | the release tick, which runs it every 15 minutes, or by hand |

Reviews and plans start from GitHub and web UI events, not from a schedule. Specs, ADRs and test reports reach Lore from each repository's CI on every push to its default branch.

## Run a sweep by hand

Every sweep in `apps/stations/src/work/` also answers `POST /api/stations/<name>` on the stations service, authenticated with `LORE_STATION_TOKEN`. The name is the sweep's folder, such as `digest-tick`, `loop-tick` or `merge-check`. The stations pod listens on `:8080` and has Node but no `curl`, so run the request from inside it with Node:

```bash
kubectl exec -n lore-stations deploy/lore-stations -- node -e '
fetch("http://localhost:8080/api/stations/digest-tick", {
  method: "POST",
  headers: {
    authorization: "Bearer " + process.env.LORE_STATION_TOKEN,
    "content-type": "application/json",
  },
  body: JSON.stringify({ repo: "acme/payments", force: true }),
}).then(async (r) => console.log(r.status, await r.text()))'
```

A JSON object in the body becomes the sweep's parameters. With no body, the sweep runs as its tick would. Some sweeps read parameters:

| Sweep | Parameter | Effect |
| --- | --- | --- |
| `digest-tick` | `repo` | only that repository |
| `digest-tick` | `force: true` | skips the check that a channel's time has come |
| `changelog-tick` | `repo` | only that repository |
| `changelog-tick` | `weeks` | backfills that many finished weeks |

The route answers `200` with `{ job, summary }`. It answers `409` while the same sweep is still running, and `404` with the list of names it knows for a name it does not.
