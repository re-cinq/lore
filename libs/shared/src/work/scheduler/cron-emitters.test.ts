import { describe, expect, it } from "vitest";
import { CRON_EMITTERS, cronTickEventNames } from "./cron-emitters.js";

describe("cronTickEventNames", () => {
  it("names no tick for gap_detection, spec_drift, spec_coverage_backfill or spec_coverage_validate, whose lines only the old Floor walked", () => {
    const removed = [
      "cron.gap_detection.tick",
      "cron.spec_drift.tick",
      "cron.spec_coverage_backfill.tick",
      "cron.spec_coverage_validate.tick",
    ];

    expect(
      cronTickEventNames().filter((name) => removed.includes(name)),
    ).toEqual([]);
  });

  it("still names cron.spec_upkeep.tick, the weekly line that replaced the drift and backfill fan-outs", () => {
    expect(cronTickEventNames()).toContain("cron.spec_upkeep.tick");
  });

  it("names no tick that only the old Floor answered: stale_task_check, assembly_line_reaper, agent_watcher_reconcile, lease_reaper, llm_credit_probe", () => {
    const floorOnly = [
      "cron.stale_task_check.tick",
      "cron.assembly_line_reaper.tick",
      "cron.agent_watcher_reconcile.tick",
      "cron.lease_reaper.tick",
      "cron.llm_credit_probe.tick",
    ];

    expect(
      cronTickEventNames().filter((name) => floorOnly.includes(name)),
    ).toEqual([]);
  });
  it("names no tick for spec_task_executor, the second dispatcher the backlog implementation loop replaced", () => {
    expect(cronTickEventNames()).not.toContain("cron.spec_task_executor.tick");
  });

  it("schedules webhook_ensure weekly on Monday at 03:00 UTC", () => {
    expect(
      CRON_EMITTERS.find((emitter) => emitter.name === "webhook_ensure"),
    ).toMatchObject({ schedule: "0 3 * * 1" });
  });

  it("schedules pack_sync every 15 minutes", () => {
    expect(
      CRON_EMITTERS.find((emitter) => emitter.name === "pack_sync"),
    ).toMatchObject({ schedule: "*/15 * * * *" });
  });

  it("schedules utopia_backfill weekly on Sunday at 02:30 UTC", () => {
    expect(
      CRON_EMITTERS.find((emitter) => emitter.name === "utopia_backfill"),
    ).toMatchObject({ schedule: "30 2 * * 0" });
  });

  it("schedules release every 15 minutes and names cron.release.tick", () => {
    expect({
      emitter: CRON_EMITTERS.find((emitter) => emitter.name === "release"),
      named: cronTickEventNames().includes("cron.release.tick"),
    }).toMatchObject({
      emitter: { schedule: "*/15 * * * *" },
      named: true,
    });
  });

  it("schedules rework_after_merge weekly on Monday at 05:00 UTC and names cron.rework_after_merge.tick", () => {
    expect({
      emitter: CRON_EMITTERS.find(
        (emitter) => emitter.name === "rework_after_merge",
      ),
      named: cronTickEventNames().includes("cron.rework_after_merge.tick"),
    }).toMatchObject({
      emitter: { schedule: "0 5 * * 1" },
      named: true,
    });
  });

  it("schedules auto_merge every 5 minutes and names cron.auto_merge.tick", () => {
    expect({
      emitter: CRON_EMITTERS.find((emitter) => emitter.name === "auto_merge"),
      named: cronTickEventNames().includes("cron.auto_merge.tick"),
    }).toMatchObject({
      emitter: { schedule: "*/5 * * * *" },
      named: true,
    });
  });
});
