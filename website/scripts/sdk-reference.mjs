// Which files the SDK reference is written from (specs/lore-sdk FR-035): the
// source of every entry @re-cinq/lore-sdk exports, read from its manifest, so
// an entry added to the package is in the reference with no second list.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const sdk = join(dirname(fileURLToPath(import.meta.url)), "../../libs/sdk");
const BUILT_TYPES = /^\.\/dist\/(.+)\.d\.ts$/;

/** The source file of each entry a manifest exports, from the website folder: `./dist/x.d.ts` is built from `src/x.ts`. */
export function entryPoints(manifest) {
  return Object.entries(manifest.exports).map(([entry, exported]) => {
    const types = typeof exported === "string" ? undefined : exported.types;
    const [, source] = BUILT_TYPES.exec(types ?? "") ?? [];

    if (!source) {
      throw new Error(
        `the SDK entry ${entry} names no built types under ./dist: ${types ?? "it names no types"}`,
      );
    }

    return `../libs/sdk/src/${source}.ts`;
  });
}

export function sdkEntryPoints() {
  return entryPoints(
    JSON.parse(readFileSync(join(sdk, "package.json"), "utf8")),
  );
}
