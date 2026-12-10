import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Manifest {
  name: string;
  private?: boolean;
  license: string;
  type: string;
  files: string[];
  exports: Record<string, Record<string, string>>;
  publishConfig: { access: string };
  repository: { type: string; url: string; directory: string };
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional: boolean }>;
  devDependencies: Record<string, string>;
  scripts: Record<string, string>;
}

const MANIFEST = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as Manifest;
const FLOOR = ["@re-cinq/floor-station", "@re-cinq/floor-studio"];
const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");

describe("the package's manifest", () => {
  it("names ^0.15.0 of floor-station and floor-studio as optional peers, is tested with 0.15.0 of both, and installs zod alone", () => {
    const { dependencies, peerDependencies, peerDependenciesMeta } = MANIFEST;

    expect({
      installed: Object.keys(dependencies),
      peers: peerDependencies,
      optional: FLOOR.map((name) => peerDependenciesMeta[name].optional),
      tested: FLOOR.map((name) => MANIFEST.devDependencies[name]),
    }).toEqual({
      installed: ["zod"],
      peers: {
        "@re-cinq/floor-station": "^0.15.0",
        "@re-cinq/floor-studio": "^0.15.0",
      },
      optional: [true, true],
      tested: ["0.15.0", "0.15.0"],
    });
  });

  it("has the shape ADR-045 asks of a published package: scope, licence, ESM, dist alone, types first, public access and its folder in the repository", () => {
    const { name, license, type, files, publishConfig, repository } = MANIFEST;

    expect({
      name,
      private: MANIFEST.private,
      license,
      type,
      files,
      publishConfig,
      repository,
      typesFirst: Object.values(MANIFEST.exports).map(
        (entry) => Object.keys(entry)[0],
      ),
    }).toEqual({
      name: "@re-cinq/lore-sdk",
      private: undefined,
      license: "Apache-2.0",
      type: "module",
      files: ["dist"],
      publishConfig: { access: "public" },
      repository: {
        type: "git",
        url: "git+https://github.com/re-cinq/lore.git",
        directory: "libs/sdk",
      },
      typesFirst: ["types", "types", "types", "types"],
    });
  });

  it("builds dist before it is packed, so a pack of a clean checkout is not empty", () => {
    expect(MANIFEST.scripts.prepack).toBe("npm run build");
  });

  it("names in its README the floor minor its peers name, and links no file by a path the tarball does not hold", () => {
    const peerMinor = /\^(\d+\.\d+)\./.exec(
      MANIFEST.peerDependencies["@re-cinq/floor-studio"],
    )?.[1];
    const relativeLinks = [
      ...README.matchAll(/\]\((?!https:\/\/|#)([^)]+)\)/g),
    ].map(([, target]) => target);

    expect({
      floor: /floor-studio` (\d+\.\d+), the range/.exec(README)?.[1],
      relativeLinks,
    }).toEqual({ floor: peerMinor, relativeLinks: [] });
  });
});
