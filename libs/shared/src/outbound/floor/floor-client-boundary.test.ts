import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  ".next",
  "build",
  "coverage",
]);

function filesMatching(pattern: RegExp): string[] {
  return ["apps", "libs"]
    .flatMap((root) => productionFiles(path.join(REPO_ROOT, root)))
    .filter((file) => pattern.test(readFileSync(file, "utf8")))
    .map((file) => path.relative(REPO_ROOT, file))
    .sort();
}

function productionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      return SKIPPED_DIRECTORIES.has(entry.name) ? [] : productionFiles(full);
    }

    return /\.tsx?$/.test(entry.name) &&
      !/\.(test|fixtures)\.tsx?$/.test(entry.name)
      ? [full]
      : [];
  });
}

describe("where a floor client is built and a line is started", () => {
  it("builds a floor client with createFloorClient in floor-client.ts and recorded-floor.ts only", () => {
    expect(filesMatching(/\bcreateFloorClient\b/)).toEqual([
      "libs/shared/src/outbound/floor/floor-client.ts",
      "libs/shared/src/outbound/floor/recorded-floor.ts",
    ]);
  });

  it("takes a client that skips the mirror refusal with floorClientFrom in the files that only read or write definitions", () => {
    expect(filesMatching(/\bfloorClientFrom\b/)).toEqual([
      "apps/lore-api/src/transport/routes/floor/git-credential-deps.ts",
      "apps/lore-api/src/work/floor/floor-migrations.ts",
      "apps/lore-api/src/work/floor/seed-floor-pipelines.ts",
      "apps/lore-api/src/work/pack/production-pack-deps.ts",
      "libs/shared/src/outbound/floor/floor-client.ts",
      "libs/shared/src/outbound/project/lib/project-factory.ts",
    ]);
  });

  it("starts a line with lines.start in floor-line-start.ts, upgrade-run.ts and the mirror-refusal.ts and run-starts.ts that guard it only", () => {
    expect(filesMatching(/\blines\.start\(/)).toEqual([
      "apps/lore-api/src/work/floor/upgrade-run.ts",
      "libs/shared/src/outbound/floor/floor-line-start.ts",
      "libs/shared/src/outbound/floor/mirror-refusal.ts",
      "libs/shared/src/outbound/floor/run-starts.ts",
    ]);
  });

  it("calls startLine in FloorRuns only", () => {
    expect(filesMatching(/(?<!function )\bstartLine\(/)).toEqual([
      "libs/shared/src/outbound/project/runs/runs.ts",
    ]);
  });
});

const STARTER_ROOTS = ["apps/stations/src", "libs/shared/src/work"];
const CONSTANT_ROOTS = ["apps/stations/src", "libs/shared/src"];
const SHIPPED_PIPELINES = "libs/assembly-lines/src/floor-pipelines";

function starterFiles(): string[] {
  return STARTER_ROOTS.flatMap((root) =>
    productionFiles(path.join(REPO_ROOT, root)),
  );
}

function shippedLineIds(): string[] {
  const directory = path.join(REPO_ROOT, SHIPPED_PIPELINES);

  return readdirSync(directory)
    .filter((name) => name.endsWith(".yaml"))
    .flatMap(
      (name) =>
        /^line:\s*\n\s+id:\s*(\S+)/m.exec(
          readFileSync(path.join(directory, name), "utf8"),
        )?.[1] ?? [],
    );
}

function namedLines(sources: string[]): string[] {
  const calls = sources.flatMap((source) => [
    ...source.matchAll(/(?<!deps)\.start\(\s*("[^"]+"|[A-Za-z_][\w.]*)\s*,/g),
    ...source.matchAll(/blueprintName:\s*("[^"]+")/g),
  ]);

  return calls.map((call) => call[1]);
}

function resolvedLine(name: string, sources: string[]): string {
  if (name.startsWith('"')) {
    return name.slice(1, -1);
  }
  const declaration = new RegExp(
    `(?:const|let)\\s+${name}\\b[^=\\n]*=\\s*"([^"]+)"`,
  );

  return (
    sources.map((source) => declaration.exec(source)?.[1]).find(Boolean) ??
    `unresolved:${name}`
  );
}

describe("what starts a line without a person asking (FR-RP-20)", () => {
  it("names a shipped line id in every start of the stations and the shared work, so none can start a repository line", () => {
    const constants = CONSTANT_ROOTS.flatMap((root) =>
      productionFiles(path.join(REPO_ROOT, root)),
    ).map((file) => readFileSync(file, "utf8"));
    const sources = starterFiles().map((file) => readFileSync(file, "utf8"));
    const started = [
      ...new Set(
        namedLines(sources).map((name) => resolvedLine(name, constants)),
      ),
    ].sort();

    expect(started.filter((line) => !shippedLineIds().includes(line))).toEqual(
      [],
    );
    expect(started.length).toBeGreaterThan(10);
  });

  it("builds no repository line id in the stations and the shared work, which never read a repository's synced lines", () => {
    const sources = starterFiles().map((file) => [
      file,
      readFileSync(file, "utf8"),
    ]);

    expect(
      sources
        .filter(([, source]) =>
          /\b(lineFloorId|repoScopeOf|ownLineFloorId|repo_pack_syncs|RepoPackSyncs?)\b/.test(
            source,
          ),
        )
        .map(([file]) => path.relative(REPO_ROOT, file)),
    ).toEqual([]);
  });
});
