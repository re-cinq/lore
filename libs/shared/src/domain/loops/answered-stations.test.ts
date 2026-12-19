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
});
