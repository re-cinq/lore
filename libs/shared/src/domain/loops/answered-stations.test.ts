import { readFileSync } from "node:fs";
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
  it("names only stations the shipped line of each entry holds", () => {
    const missing = Object.entries(ANSWERED_STATIONS).flatMap(
      ([line, stations]) => {
        const held = shippedNodeIds(line);

        return stations
          .filter((station) => !held.includes(station))
          .map((station) => `${line}/${station}`);
      },
    );

    expect(missing).toEqual([]);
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

  it("answers nothing for code-review, a line Lore answers no station of by name", () => {
    expect(missingAnsweredStations("code-review", [])).toEqual([]);
  });
});
