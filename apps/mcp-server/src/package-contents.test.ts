import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PACKAGE_ROOT, whilePacking } from "./test-pack.js";

const REPO_ROOT = resolve(PACKAGE_ROOT, "../..");
const RETIRED_SKILL = join(PACKAGE_ROOT, "assets/skills/retired-skill");
const TSC_LEFTOVER = join(PACKAGE_ROOT, "dist/tsc-leftover.js");
const SOURCE_OF_BIN_SCRIPT: Record<string, string> = {
  "assets/bin/lore-doctor.sh": "lore-doctor.sh",
  "assets/bin/lore-mcp": "lore-mcp-launcher.sh",
  "assets/bin/lore-merge-settings.js": "lore-merge-settings.js",
  "assets/bin/lore-status-cache.sh": "lore-status-cache.sh",
  "assets/bin/lore-statusline.sh": "lore-statusline.sh",
  "assets/bin/lore-version-check.mjs": "lore-version-check.mjs",
};
const BIN_SCRIPTS = Object.keys(SOURCE_OF_BIN_SCRIPT);

interface StagedFiles {
  scripts: string[][];
  vsix: Buffer;
  bundle: string;
}

interface PackedFile {
  path: string;
  mode: number;
}

function filesUnder(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)));
}

function stagedFiles(): StagedFiles {
  return {
    scripts: BIN_SCRIPTS.map((script) => [
      script,
      readFileSync(join(PACKAGE_ROOT, script), "utf8"),
    ]),
    vsix: readFileSync(join(PACKAGE_ROOT, "assets/lore-vscode.vsix")),
    bundle: readFileSync(join(PACKAGE_ROOT, "dist/index.js"), "utf8"),
  };
}

describe("the package npm publishes", () => {
  let packed: PackedFile[] = [];
  let paths: string[] = [];
  let staged: StagedFiles = {
    scripts: [],
    vsix: Buffer.alloc(0),
    bundle: "",
  };

  beforeAll(() => {
    mkdirSync(RETIRED_SKILL, { recursive: true });
    writeFileSync(join(RETIRED_SKILL, "SKILL.md"), "retired\n");
    mkdirSync(join(PACKAGE_ROOT, "dist"), { recursive: true });
    writeFileSync(TSC_LEFTOVER, "export {};\n");

    const pack = whilePacking(() => {
      const run = spawnSync("npm", ["pack", "--dry-run", "--json"], {
        cwd: PACKAGE_ROOT,
        encoding: "utf8",
      });

      staged = run.status === 0 ? stagedFiles() : staged;

      return run;
    });

    expect(pack.status, pack.stderr).toBe(0);

    const [report] = JSON.parse(pack.stdout) as [{ files: PackedFile[] }];

    packed = report.files;
    paths = packed.map((file) => file.path).sort();
  }, 120_000);

  afterAll(() => {
    rmSync(TSC_LEFTOVER, { force: true });
    rmSync(join(PACKAGE_ROOT, "dist/extension-meta.json"), { force: true });
  });

  it("names @re-cinq/lore-mcp with the lore-mcp bin, Node 22 and public access from apps/mcp-server", () => {
    const manifest = JSON.parse(
      readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"),
    ) as Record<string, unknown>;

    expect(manifest).toMatchObject({
      name: "@re-cinq/lore-mcp",
      license: "Apache-2.0",
      type: "module",
      exports: { ".": "./dist/index.js" },
      bin: { "lore-mcp": "dist/index.js" },
      engines: { node: ">=22" },
      publishConfig: { access: "public" },
      repository: {
        url: "git+https://github.com/re-cinq/lore.git",
        directory: "apps/mcp-server",
      },
    });
  });

  it("packs the bundle, the templates, the skills, the six scripts, lore-vscode.vsix and nothing else", () => {
    const templates = filesUnder(
      join(REPO_ROOT, "libs/server-core/templates"),
    ).map((file) => `dist/templates/${file}`);
    const skills = filesUnder(join(REPO_ROOT, ".claude/skills")).map(
      (file) => `assets/skills/${file}`,
    );

    expect(templates).toContain("dist/templates/default.yaml");
    expect(skills).toContain("assets/skills/lore-help/SKILL.md");
    expect(paths).toEqual(
      [
        "LICENSE",
        "README.md",
        "package.json",
        "dist/index.js",
        "assets/lore-vscode.vsix",
        ...BIN_SCRIPTS,
        ...templates,
        ...skills,
      ].sort(),
    );
  });

  it("leaves out retired-skill, which .claude/skills no longer holds", () => {
    expect(paths).not.toContain("assets/skills/retired-skill/SKILL.md");
  });

  it("leaves out dist/tsc-leftover.js, a file the bundle did not write", () => {
    expect(paths).not.toContain("dist/tsc-leftover.js");
  });

  it("packs the six scripts of ~/.lore/bin as executables", () => {
    const modes = packed
      .filter((file) => file.path.startsWith("assets/bin/"))
      .map((file) => [file.path, file.mode.toString(8)]);

    expect(modes).toEqual(BIN_SCRIPTS.map((script) => [script, "755"]));
  });

  it("packs each script with the bytes of its source in scripts/, lore-mcp from lore-mcp-launcher.sh", () => {
    expect(staged.scripts).toEqual(
      BIN_SCRIPTS.map((script) => [
        script,
        readFileSync(
          join(REPO_ROOT, "scripts", SOURCE_OF_BIN_SCRIPT[script]),
          "utf8",
        ),
      ]),
    );
  });

  it("starts dist/index.js with #!/usr/bin/env node, so npx can run the bin", () => {
    const [firstLine] = staged.bundle.split("\n");

    expect(firstLine).toBe("#!/usr/bin/env node");
  });

  it("bundles the extension from libs/shared/src, with no file of libs/shared/dist", () => {
    const metafilePath = join(PACKAGE_ROOT, "dist/extension-meta.json");
    const bundle = whilePacking(() =>
      spawnSync(
        process.execPath,
        ["esbuild.mjs", `--metafile=${metafilePath}`],
        {
          cwd: join(REPO_ROOT, "apps/vscode-extension"),
          encoding: "utf8",
        },
      ),
    );
    const { inputs } = JSON.parse(readFileSync(metafilePath, "utf8")) as {
      inputs: Record<string, unknown>;
    };
    const fromShared = Object.keys(inputs).filter((input) =>
      input.includes("libs/shared/"),
    );

    expect(bundle.status, bundle.stderr).toBe(0);
    expect(fromShared).toContain("../../libs/shared/src/lib/enforce.ts");
    expect(fromShared.filter((input) => input.includes("/dist/"))).toEqual([]);
  });

  it("packs a lore-vscode.vsix that is a zip archive", () => {
    expect(staged.vsix.subarray(0, 2).toString()).toBe("PK");
  });
});
