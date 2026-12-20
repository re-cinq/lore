import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  ANSWERED_STATIONS,
  missingAnsweredStations,
} from "./answered-stations.js";

const SHIPPED_PIPELINES = fileURLToPath(
  new URL("../../../../assembly-lines/src/floor-pipelines/", import.meta.url),
);

function shippedNodeIds(line: string): string[] {
  const file = parse(
    readFileSync(`${SHIPPED_PIPELINES}${line}.yaml`, "utf8"),
  ) as { line: { id: string; nodes: { id: string }[] } };

  return file.line.nodes.map((node) => node.id);
}

describe("ANSWERED_STATIONS", () => {
  it("names only stations the shipped line holds, for each line Lore ships", () => {
    const shippedEntries = Object.entries(ANSWERED_STATIONS).filter(([line]) =>
      existsSync(`${SHIPPED_PIPELINES}${line}.yaml`),
    );
    const missing = shippedEntries.flatMap(([line, stations]) => {
      const held = shippedNodeIds(line);

      return stations
        .filter((station) => !held.includes(station))
        .map((station) => `${line}/${station}`);
    });

    expect(missing).toEqual([]);
  });

  it("names the steps Lore reads for each of the five planning lines", () => {
    expect(ANSWERED_STATIONS).toMatchObject({
      "plan-create": ["analyze"],
      "plan-refine": ["analyze", "plan-pass-end"],
      "plan-validate": ["validate", "plan-findings"],
      "plan-prototype": ["sketch", "sketch-pass-end"],
      "plan-approve": [
        "analyse-specs",
        "open-spec-pr",
        "merged",
        "rework",
        "plan-handback",
      ],
    });
  });

  it("holds await-ci, await-pr and sync-pr for implementation-loop and await-merge for auto-merge", () => {
    expect({
      loop: ANSWERED_STATIONS["implementation-loop"],
      merge: ANSWERED_STATIONS["auto-merge"],
    }).toEqual({
      loop: ["await-ci", "await-pr", "sync-pr"],
      merge: ["await-merge"],
    });
  });
});

describe("missingAnsweredStations", () => {
  it("answers await-pr and sync-pr for an implementation-loop that holds await-ci alone", () => {
    expect(
      missingAnsweredStations("implementation-loop", ["dod", "await-ci"]),
    ).toEqual(["await-pr", "sync-pr"]);
  });

  it("answers plan-findings for a plan-validate that holds validate alone, and nothing once it holds both", () => {
    expect({
      validateAlone: missingAnsweredStations("plan-validate", ["validate"]),
      both: missingAnsweredStations("plan-validate", [
        "validate",
        "plan-findings",
      ]),
    }).toEqual({ validateAlone: ["plan-findings"], both: [] });
  });

  it("answers nothing for code-review, a line Lore answers no station of by name", () => {
    expect(missingAnsweredStations("code-review", [])).toEqual([]);
  });

  it("holds await-ci for onboard and spec-upkeep and human-gate for issue-triage in ANSWERED_STATIONS", () => {
    expect({
      onboard: ANSWERED_STATIONS.onboard,
      upkeep: ANSWERED_STATIONS["spec-upkeep"],
      triage: ANSWERED_STATIONS["issue-triage"],
    }).toEqual({
      onboard: ["await-ci"],
      upkeep: ["await-ci"],
      triage: ["human-gate"],
    });
  });
});

const REPO_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const CALLER_GROUPS = {
  prReadyCheck: {
    files: ["apps/stations/src/work/pr-ready-check/floor-ci-wait.ts"],
    lines: ["onboard", "implementation-loop", "spec-upkeep", "auto-merge"],
    stations: ["await-ci", "await-pr", "await-merge"],
  },
  upkeepStart: {
    files: ["libs/shared/src/work/backlog/loop-pr-upkeep.ts"],
    lines: ["implementation-loop"],
    stations: ["sync-pr"],
  },
  issueTriage: {
    files: [
      "apps/stations/src/work/issue-triage-tick/run.ts",
      "apps/stations/src/events/handlers.ts",
    ],
    lines: ["issue-triage"],
    stations: ["human-gate"],
  },
  planning: {
    files: [
      "libs/shared/src/outbound/project/plans/floor-plan-runs.ts",
      "libs/shared/src/outbound/project/plans/floor-plan-by-hand.ts",
      "libs/shared/src/outbound/project/plans/planning-line.ts",
      "libs/shared/src/outbound/project/plans/refine-refusal.ts",
    ],
    lines: [
      "plan-create",
      "plan-refine",
      "plan-validate",
      "plan-prototype",
      "plan-approve",
    ],
    stations: [
      "analyze",
      "plan-pass-end",
      "validate",
      "plan-findings",
      "sketch",
      "sketch-pass-end",
      "analyse-specs",
      "open-spec-pr",
      "merged",
      "rework",
      "plan-handback",
    ],
  },
} as const;

function callerSummary(group: {
  readonly files: readonly string[];
  readonly lines: readonly string[];
  readonly stations: readonly string[];
}) {
  const sources = group.files.map(
    (file) => [file, readRepoFile(file)] as const,
  );
  const withoutImport = sources
    .filter(([, text]) => !answeredImports(text).length)
    .map(([file]) => file);
  const hardcoded = sources.flatMap(([file, text]) =>
    hardcodedStations(text, group.stations).map((s) => `${file}:${s}`),
  );
  const tableStations = [
    ...new Set(group.lines.flatMap((line) => ANSWERED_STATIONS[line] ?? [])),
  ];

  return {
    withoutImport,
    hardcoded,
    missingFromTable: group.stations.filter((s) => !tableStations.includes(s)),
    imports: [
      ...new Set(sources.flatMap(([, text]) => answeredImports(text))),
    ].sort(),
  };
}

function readRepoFile(relativePath: string): string {
  return readFileSync(`${REPO_ROOT}${relativePath}`, "utf8");
}

function answeredImports(source: string): string[] {
  return [
    ...source.matchAll(
      /import\s*\{([^}]+)\}\s*from\s*"[^"]*answered-stations\.js"/gs,
    ),
  ].flatMap((match) =>
    match[1]
      .split(",")
      .map((symbol) => symbol.trim())
      .filter(Boolean),
  );
}

function hardcodedStations(
  source: string,
  stations: readonly string[],
): string[] {
  const withoutPrState = source.replace(
    /type SpecPrState\s*=\s*"open"\s*\|\s*"closed"\s*\|\s*"merged"\s*\|\s*null;/,
    "",
  );

  return stations.filter(
    (station) =>
      withoutPrState.includes(`"${station}"`) ||
      withoutPrState.includes(`'${station}'`) ||
      withoutPrState.includes(`.${station}.`),
  );
}

describe("callers reading ANSWERED_STATIONS (FR-RP-23a)", () => {
  it("reads the station names of pr-ready-check, loop upkeep, issue triage and planning from answered-stations.ts with none hardcoded", () => {
    expect({
      prReadyCheck: callerSummary(CALLER_GROUPS.prReadyCheck),
      upkeepStart: callerSummary(CALLER_GROUPS.upkeepStart),
      issueTriage: callerSummary(CALLER_GROUPS.issueTriage),
      planning: callerSummary(CALLER_GROUPS.planning),
    }).toEqual({
      prReadyCheck: {
        withoutImport: [],
        hardcoded: [],
        missingFromTable: [],
        imports: ["ANSWERED_STATIONS", "AWAIT_CI", "AWAIT_MERGE", "AWAIT_PR"],
      },
      upkeepStart: {
        withoutImport: [],
        hardcoded: [],
        missingFromTable: [],
        imports: ["SYNC_PR"],
      },
      issueTriage: {
        withoutImport: [],
        hardcoded: [],
        missingFromTable: [],
        imports: ["TRIAGE_HUMAN_GATE"],
      },
      planning: {
        withoutImport: [],
        hardcoded: [],
        missingFromTable: [],
        imports: [
          "ANSWERED_STATIONS",
          "PLAN_ANALYSE_SPECS",
          "PLAN_ANALYZE",
          "PLAN_AUTHOR",
          "PLAN_HANDBACK",
          "PLAN_MERGED",
          "PLAN_OPEN_SPEC_PR",
          "PLAN_REWORK",
          "PLAN_SKETCH",
        ],
      },
    });
  });
});
