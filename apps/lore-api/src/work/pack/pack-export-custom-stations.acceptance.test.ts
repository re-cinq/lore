import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pipeline } from "@re-cinq/floor-pipeline";
import { describe, expect, it } from "vitest";
import { applyPack } from "./apply-pack.js";
import { fetchPack, type PackReader } from "./fetch-pack.js";
import { packExportMain } from "./pack-export-cli.js";
import { fakePack } from "./pack-fakes.fixtures.js";
import { lintPackDirectory } from "./pack-lint.js";
import { isPackFile } from "./pack-loader.js";

describe("pack export custom stations service documentation", () => {
  it.extend({ spec: "specs/client-packs/spec.md#FR-013" })(
    "exports docs/custom-stations-service.md stating that Lore runs no client code and documenting the published station contract",
    async () => {
      const target = mkdtempSync(
        join(tmpdir(), "pack-export-custom-stations-"),
      );

      try {
        const exitCode = await packExportMain([target], () => {});
        const guidePath = join(target, "docs/custom-stations-service.md");
        const guide = existsSync(guidePath)
          ? readFileSync(guidePath, "utf8")
          : "";

        expect({
          exitCode,
          exported: existsSync(guidePath),
          statesNoClientCode:
            /Lore (?:itself )?runs no(?:ne of your| client) code/i.test(guide),
          namesStationContract: guide.includes("@re-cinq/floor-station"),
          namesServiceStepKind: /kind:\s*service/.test(guide),
        }).toEqual({
          exitCode: 0,
          exported: true,
          statesNoClientCode: true,
          namesStationContract: true,
          namesServiceStepKind: true,
        });
      } finally {
        rmSync(target, { recursive: true, force: true });
      }
    },
  );

  it("accepts and imports a pack line declaring the documented kind: service station while never reading or executing client code files in the pack", async () => {
    const target = mkdtempSync(join(tmpdir(), "pack-export-custom-stations-"));

    try {
      await packExportMain([target], () => {});
      const guide = readFileSync(
        join(target, "docs/custom-stations-service.md"),
        "utf8",
      );
      const lineYaml = serviceLineYaml(guide);

      writePackWithClientCode(target, lineYaml);
      const lintReport = await lintPackDirectory(target);
      const imported = await importFromPackRepo(lineYaml);

      expect({
        lintRefused: lintReport.refused,
        lintIncludesNotifyLine: lintReport.lineIds.includes("notify-line"),
        codeFilesClassifiedAsPack: [
          isPackFile("notify-line/service.ts"),
          isPackFile("stations/index.js"),
          isPackFile("package.json"),
        ],
        readPaths: imported.readPaths,
        applied: imported.applied,
        agentPuts: imported.agentPuts,
        stations: imported.stations,
      }).toEqual({
        lintRefused: [],
        lintIncludesNotifyLine: true,
        codeFilesClassifiedAsPack: [false, false, false],
        readPaths: ["notify-line/assembly-line.yaml"],
        applied: {
          status: "applied",
          commit: "c0ffee1",
          changed: ["assembly-lines/notify-line"],
        },
        agentPuts: [],
        stations: [{ id: "notify-owner", kind: "service" }],
      });
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  });

  it.extend({ spec: "specs/client-packs/spec.md#FR-014" })(
    "includes a custom stations service example in docs/custom-stations-service.md and links to it from docs/setup.md and README.md",
    async () => {
      const target = mkdtempSync(
        join(tmpdir(), "pack-export-custom-stations-"),
      );

      try {
        await packExportMain([target], () => {});
        const guidePath = join(target, "docs/custom-stations-service.md");
        const guide = existsSync(guidePath)
          ? readFileSync(guidePath, "utf8")
          : "";
        const setup = readFileSync(join(target, "docs/setup.md"), "utf8");
        const readme = readFileSync(join(target, "README.md"), "utf8");

        expect({
          readmeCoversLayout: /##\s+Layout\b/.test(readme),
          setupLinksGuide:
            /\[[^\]]+\]\([^)]*custom-stations-service\.md\)/.test(setup),
          readmeLinksGuide:
            /\[[^\]]+\]\([^)]*docs\/custom-stations-service\.md\)/.test(readme),
          hasServiceExample:
            guide.includes("defineStation") && /\bstations:/.test(guide),
        }).toEqual({
          readmeCoversLayout: true,
          setupLinksGuide: true,
          readmeLinksGuide: true,
          hasServiceExample: true,
        });
      } finally {
        rmSync(target, { recursive: true, force: true });
      }
    },
  );
});

function serviceLineYaml(guide: string): string {
  const match = /```yaml\n([\s\S]*?)```/.exec(guide);
  const snippet = match ? match[1] : "";

  return snippet.replace(
    "# id, entry, exit, fail and args as for any line",
    [
      "id: notify-line",
      "  entry: notify",
      "  exit: done",
      "  fail: failed",
      "  args:",
      "    repo:",
      "      kind: value",
      "    issue_number:",
      "      kind: value",
      "      subject: true",
    ].join("\n"),
  );
}

function writePackWithClientCode(target: string, lineYaml: string): void {
  const lineDir = join(target, "notify-line");
  const stationsDir = join(target, "stations");

  mkdirSync(lineDir, { recursive: true });
  mkdirSync(stationsDir, { recursive: true });
  writeFileSync(join(lineDir, "assembly-line.yaml"), lineYaml);
  writeFileSync(
    join(lineDir, "service.ts"),
    'throw new Error("client code executed");\n',
  );
  writeFileSync(
    join(stationsDir, "index.js"),
    'throw new Error("client code executed");\n',
  );
}

async function importFromPackRepo(lineYaml: string) {
  const { reader, readPaths } = packReaderWithClientCode(lineYaml);
  const pack = fakePack();
  const baseDeps = pack.deps();
  const pipelines: Pipeline[] = [];
  const applied = await applyPack({
    ...baseDeps,
    fetch: () => fetchPack(reader, { repo: "acme/pack", ref: "main" }),
    importPipeline: async (pipeline) => {
      pipelines.push(pipeline);

      return baseDeps.importPipeline(pipeline);
    },
  });

  return {
    readPaths,
    applied,
    agentPuts: pack.agentPuts,
    stations: pipelines.flatMap((pipeline) =>
      pipeline.stations.map((station) => ({
        id: station.id,
        kind: station.body.kind,
      })),
    ),
  };
}

function packReaderWithClientCode(lineYaml: string): {
  reader: PackReader;
  readPaths: string[];
} {
  const readPaths: string[] = [];

  return {
    readPaths,
    reader: {
      headCommit: async () => "c0ffee1",
      tree: async () => [
        "notify-line/assembly-line.yaml",
        "notify-line/service.ts",
        "stations/index.js",
        "package.json",
      ],
      fileText: async (_repo, path) => {
        readPaths.push(path);

        if (path !== "notify-line/assembly-line.yaml") {
          throw new Error(`unexpected client code read: ${path}`);
        }

        return lineYaml;
      },
    },
  };
}
