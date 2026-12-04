import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Manifest {
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional: boolean }>;
  devDependencies: Record<string, string>;
}

const MANIFEST = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as Manifest;
const FLOOR = ["@re-cinq/floor-station", "@re-cinq/floor-studio"];

describe("the package's manifest", () => {
  it("names ^0.13.0 of floor-station and floor-studio as optional peers, is tested with 0.13.0 of both, and installs zod alone", () => {
    const { dependencies, peerDependencies, peerDependenciesMeta } = MANIFEST;

    expect({
      installed: Object.keys(dependencies),
      peers: peerDependencies,
      optional: FLOOR.map((name) => peerDependenciesMeta[name].optional),
      tested: FLOOR.map((name) => MANIFEST.devDependencies[name]),
    }).toEqual({
      installed: ["zod"],
      peers: {
        "@re-cinq/floor-station": "^0.13.0",
        "@re-cinq/floor-studio": "^0.13.0",
      },
      optional: [true, true],
      tested: ["0.13.0", "0.13.0"],
    });
  });
});
