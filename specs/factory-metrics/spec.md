# Feature Specification: Factory Metrics

| Field     | Value                                                                    |
|-----------|--------------------------------------------------------------------------|
| Feature   | Factory Metrics                                                          |
| Status    | In Progress                                                              |
| Created   | 2026-11-26                                                               |
| Owner     | Platform Engineering                                                     |
| Builds on | [ADR-050](../../adrs/ADR-050-prometheus-grafana-metrics.md)              |
| Story     | [#3099](https://github.com/re-cinq/lore-security/issues/3099)            |

The factory has to show whether it improves over time, comparing each run only with its own earlier runs (WARP-300/301). The per-step basics already exist as Prometheus series: visit and run duration, tokens, cost, retries and runs settled per line on the floor, pod duration and failures on the agent controller, station runs and loop tickets in Lore. What is missing is everything above a single visit: the stage a failure happened in, the human gates, the loops back, why a run parked, which factory version ran, and the story-level numbers only Lore knows: lead time, cost per merged change, first-pass rate and human interventions. This feature adds them, each in the service that first learns the fact.

## FR1 — Where a metric lives and how it is labelled

- Every factory metric is served as Prometheus text on its service's metrics port and scraped by the cluster's kube-prometheus-stack, as ADR-050 sets out.
- A metric is recorded by the service that first learns its fact: the agent controller for what happens inside a pod, the floor for runs, visits and human stations, Lore for tickets, pull requests and reviews.
- Labels stay low-cardinality: line, station, model, outcome, reason, repo and pipeline version. No series carries a run id, ticket number or subtask id; the per-run record stays in the floor's run store.
- A value that is not known is not recorded. A run with no reported cost adds nothing to a cost series, so a missing cost reads as missing and never as zero.

## FR2 — The agent controller (ai-agent-subsystem)

- Tokens are counted as `agent_tokens_total` by model, reasoning level and direction (in, out, cache read, cache write), from the agent's final usage report. ([ai-agent-subsystem#397](https://github.com/re-cinq/ai-agent-subsystem/issues/397))
- Cost at list price is counted as `agent_cost_usd_total` by model. ([ai-agent-subsystem#398](https://github.com/re-cinq/ai-agent-subsystem/issues/398))
- A run whose pod ends without a usage report is counted as `agent_runs_killed_without_usage_total` by reason, so money spent on killed runs is visible. ([ai-agent-subsystem#399](https://github.com/re-cinq/ai-agent-subsystem/issues/399))
- `controller_run_failures_total` carries a `reason` from a fixed list, and a failure caused by a missing precondition (image pull, OOM, eviction, egress, credentials) reads `infrastructure`. ([ai-agent-subsystem#400](https://github.com/re-cinq/ai-agent-subsystem/issues/400))
- A run's CPU and memory are counted as `agent_pod_cpu_seconds_total` and `agent_pod_memory_byte_seconds_total` by model, and compute cost is a recording rule over them. ([ai-agent-subsystem#401](https://github.com/re-cinq/ai-agent-subsystem/issues/401))

## FR3 — The floor

- A failed visit is counted as `floor_visit_failures_total` by line, station and kind (service, agent, human), so the share of failures caught by deterministic stations can be read. ([floor#148](https://github.com/re-cinq/floor/issues/148))
- The wait at a human station is observed as `floor_human_wait_seconds` by line and station, from waiting since to answered at. ([floor#149](https://github.com/re-cinq/floor/issues/149))
- A human station's answer is counted as `floor_human_verdicts_total` by line, station and verdict. ([floor#150](https://github.com/re-cinq/floor/issues/150))
- Settled-run counters, run duration and cost carry `pipeline_version`, so values before and after a change of the pipeline compare. ([floor#151](https://github.com/re-cinq/floor/issues/151))
- `floor_cost_usd_total` carries an `outcome` label, so the cost of failed and cancelled attempts counts toward a change. ([floor#152](https://github.com/re-cinq/floor/issues/152))
- A visit routed to a station already visited in the run is counted as `floor_loop_backs_total` by line, from and to, and a station reaching its visit limit as `floor_loop_limit_hits_total`. ([floor#153](https://github.com/re-cinq/floor/issues/153))
- A run parked for a person is counted as `floor_runs_parked_total` by line and a reason from a fixed list: story unclear, context missing, rule unclear, model limit, infrastructure, decision needed. ([floor#154](https://github.com/re-cinq/floor/issues/154))
- A visit retried on another model is counted as `floor_visit_model_escalations_total` by line, station, from model and to model. ([floor#155](https://github.com/re-cinq/floor/issues/155))

## FR4 — Lore

- The time from a ticket queued for the implementation loop to its pull request merged is observed as `lore_ticket_lead_time_seconds` by repo and phase (queued to PR, PR to merged, total). ([#3100](https://github.com/re-cinq/lore-security/issues/3100))
- When a loop pull request merges, the floor cost of every run keyed on its ticket, upkeep and failed runs included, is observed as `lore_change_cost_usd` by repo; a change with any run of unknown cost is not observed. ([#3101](https://github.com/re-cinq/lore-security/issues/3101))
- A merged ticket is counted as `lore_tickets_first_pass_total` by repo, `passed` true only when it took one run, no test-review send-back, no CI fix, no review fix and no request for changes. ([#3102](https://github.com/re-cinq/lore-security/issues/3102)) ([validated by exports lore_tickets_first_pass_total with passed true for a clean single-run merge and passed false for multiple runs, test-review send-back, fix-ci, or changes requested @1c722537](apps/stations/src/events/first-pass-metric.acceptance.test.ts#L42), [validated by records nothing on lore_tickets_first_pass_total for unmerged closes, non-loop branches, or lookalike loop branches @e18dee68](apps/stations/src/events/first-pass-metric.acceptance.test.ts#L95), [validated by records nothing and still settles the merged ticket when floor or pull-request review lookups fail or find no runs @7b67482f](apps/stations/src/events/first-pass-metric.acceptance.test.ts#L127), [validated by records nothing on lore_tickets_first_pass_total and still settles when a merged loop pull request carries no numeric pr_number @c34c4661](apps/stations/src/events/first-pass-metric.acceptance.test.ts#L169), [validated by records nothing on lore_tickets_first_pass_total and still settles when the floor lists the run but its station visits fail @231b54fe](apps/stations/src/events/first-pass-metric.acceptance.test.ts#L195), [validated by records nothing on lore_tickets_first_pass_total and still settles when the floor answers the run list with something that is not a run list @601dccd7](apps/stations/src/events/first-pass-metric.acceptance.test.ts#L221), [validated by records nothing on lore_tickets_first_pass_total and still settles when only an upkeep run exists without a ticket run @b5b62f28](apps/stations/src/events/first-pass-metric.acceptance.test.ts#L241), [validated by records nothing on lore_tickets_first_pass_total and still settles when first-pass, runs, or pull-request readers are absent @400f1045](apps/stations/src/events/first-pass-metric.acceptance.test.ts#L265), [validated by counts a first-pass merged ticket of re-cinq/Otto as passed false under github.com/re-cinq/otto @974cc9c8](libs/shared/src/outbound/otel/metrics.test.ts#L147))
- A human action the factory needed is counted as `lore_human_interventions_total` by repo and kind: pull request closed unmerged, human commit on a loop branch, parked ticket answered, ticket edited after it was queued. ([#3103](https://github.com/re-cinq/lore-security/issues/3103))
- A request for changes on a loop pull request is counted as `lore_review_changes_requested_total` by repo. ([#3104](https://github.com/re-cinq/lore-security/issues/3104))
- A request for changes on a head the Lore code review check passed is counted as `lore_review_rejected_after_pass_total` by repo. ([#3105](https://github.com/re-cinq/lore-security/issues/3105))
- Review gaps still open on a merged pull request are shown as the gauge `lore_open_blocking_findings` by repo. ([#3106](https://github.com/re-cinq/lore-security/issues/3106))
- A ticket the loop parks as story unclear, rule unclear or decision needed is counted as `lore_tickets_parked_unclear_total` by repo and reason. ([#3107](https://github.com/re-cinq/lore-security/issues/3107))
- The time from a review requested to the review submitted is observed as `lore_review_response_seconds` by repo; it is a wait, not a person's effort. ([#3108](https://github.com/re-cinq/lore-security/issues/3108))
- A weekly sweep counts a merged fix touching files of a change merged in the last 14 days as `lore_rework_after_merge_total` by repo. ([#3109](https://github.com/re-cinq/lore-security/issues/3109))
- A test-stage deploy is counted as `lore_deploys_total`, and merged to deployed observed as `lore_merge_to_deploy_seconds`, once such a deploy event exists. ([#3110](https://github.com/re-cinq/lore-security/issues/3110))

## Derived in PromQL and Grafana

These need no new series: median and P85 by `histogram_quantile`, the number of runs by a histogram's `_count` with a "not enough runs" threshold, the weekly trend by `offset 1w`, the comparison with the previous version by `pipeline_version`, and cost at constant prices by a recording rule over tokens per model and the baseline price list. ([validated by defines a PrometheusRule recording rule in monitoring.yaml computing constant-price cost from per-model token counters and baseline Anthropic/Gemini rates @ce1c073a](libs/shared/src/domain/infra-contract/factory-metrics-dashboard.acceptance.test.ts#L60), [validated by includes Grafana dashboard panels for median and P85 quantiles, _count with a not-enough-runs threshold, offset 1w weekly trend, pipeline_version comparison, and the constant-price recording rule @cb7dca07](libs/shared/src/domain/infra-contract/factory-metrics-dashboard.acceptance.test.ts#L75))

## Out of scope

- Product metrics, measured after launch outside the factory.
- The accuracy of a pre-build estimate, since nothing estimates yet.
- Security scanner findings, since no scanner is chosen; open review gaps stand in for them.
- A person's review effort in minutes, which only that person knows.
- PRD decomposition sub-times, since PRDs are not decomposed.
