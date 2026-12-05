import { build, context } from "esbuild";
import { writeFileSync } from "node:fs";
import { workspaceSource } from "../../scripts/ci/workspace-source.mjs";

// The VS Code extension host loads a single CommonJS file and provides the
// `vscode` module itself, so it must stay external. Everything else — including
// the pure parsers from @re-cinq/lore-shared, read from their source so the
// package needs no library build first — is bundled in.
const options = {
  entryPoints: ["src/extension.ts"],
  // .cjs (not .js): the package is "type": "module", so a plain .js CJS bundle
  // would be misread as ESM by VS Code's require-based loader and fail to load.
  outfile: "dist/extension.cjs",
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node18",
  sourcemap: true,
  external: ["vscode"],
  plugins: [workspaceSource({ libraries: ["libs/shared", "libs/sdk"] })],
  logLevel: "info",
};

const watch = process.argv.includes("--watch");
// `--metafile=<path>` receives esbuild's metafile, which the package tests read.
const metafilePath = process.argv
  .find((argument) => argument.startsWith("--metafile="))
  ?.slice("--metafile=".length);

if (watch) {
  const ctx = await context(options);

  await ctx.watch();
} else {
  const { metafile } = await build({ ...options, metafile: true });

  if (metafilePath) {
    writeFileSync(metafilePath, JSON.stringify(metafile));
  }
}
