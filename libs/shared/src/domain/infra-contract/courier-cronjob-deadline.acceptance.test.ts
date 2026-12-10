import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);

interface CourierJob {
  name?: string;
  maxTimeSeconds?: number;
  deadlineSeconds?: number;
  retries?: number;
}

interface StationsChartValues {
  courierJobs?: CourierJob[];
}

const DEADLINE_FROM_ENTRY =
  /\n {6}activeDeadlineSeconds: \{\{ default 120 \.deadlineSeconds \}\}\n/;

const MAX_TIME_FROM_ENTRY = /--max-time \{\{ default 30 \.maxTimeSeconds \}\}/;

const RETRIES_FROM_ENTRY =
  /--retry \{\{ if hasKey \. "retries" \}\}\{\{ \.retries \}\}\{\{ else \}\}3\{\{ end \}\}/;

describe("courier CronJob deadline by entry", () => {
  it("takes each courier job's deadline from its entry with 120 seconds as the default, and gives importance-decay 20 minutes for its post, a 25-minute deadline and no retries", () => {
    const values = parse(
      read("deploy/chart/charts/stations-helm/values.yaml"),
    ) as StationsChartValues;
    const template = read(
      "deploy/chart/charts/stations-helm/templates/courier-cronjob.yaml",
    );
    const jobs = values.courierJobs ?? [];
    const importanceDecay = limitsOf(
      jobs.find((job) => job.name === "importance-decay"),
    );
    const othersWithDeadline = jobs
      .filter((job) => job.name !== "importance-decay")
      .filter((job) => job.deadlineSeconds !== undefined)
      .map((job) => job.name);

    expect({
      deadlineFromEntry: DEADLINE_FROM_ENTRY.test(template),
      maxTimeFromEntry: MAX_TIME_FROM_ENTRY.test(template),
      retriesFromEntry: RETRIES_FROM_ENTRY.test(template),
      importanceDecay,
      postEndsBeforeDeadline:
        importanceDecay.maxTimeSeconds < importanceDecay.deadlineSeconds,
      othersWithDeadline,
    }).toEqual({
      deadlineFromEntry: true,
      maxTimeFromEntry: true,
      retriesFromEntry: true,
      importanceDecay: {
        maxTimeSeconds: 1200,
        deadlineSeconds: 1500,
        retries: 0,
      },
      postEndsBeforeDeadline: true,
      othersWithDeadline: [],
    });
  });
});

function limitsOf(job: CourierJob | undefined): {
  maxTimeSeconds: number;
  deadlineSeconds: number;
  retries: number;
} {
  const entry = { ...job };

  return {
    maxTimeSeconds: Number(entry.maxTimeSeconds),
    deadlineSeconds: Number(entry.deadlineSeconds),
    retries: Number(entry.retries),
  };
}

function read(relative: string): string {
  return readFileSync(path.join(REPO_ROOT, relative), "utf8");
}
