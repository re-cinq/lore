import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";
import { packExport } from "./pack-export.js";
import { packExportSourcesOfCheckout } from "./pack-export-sources.js";

const USAGE = "usage: pack-export <target directory>";

/** What a pack repository holds that is not generated: its Git data, its own checks, its licence. */
const KEPT_IN_TARGET = new Set([".git", ".github", ".gitignore", "LICENSE"]);

const UNREADABLE = Symbol("unreadable");

/** Writes the export into the target, first removing everything but what the repository keeps. Answers the exit code: 0 written, 1 refused for a client pack or an unreadable floor-collection.yaml, 2 misuse. */
export async function packExportMain(
  args: string[],
  print: (line: string) => void,
): Promise<number> {
  const [target] = args;

  if (!target) {
    print(USAGE);

    return 2;
  }

  const refusal = await refusalOf(target);

  if (refusal) {
    print(`[lore] ${target} ${refusal}; refusing to export into it`);

    return 1;
  }

  const files = packExport(await packExportSourcesOfCheckout());

  await emptyExcept(target, KEPT_IN_TARGET);
  await writeFiles(target, files);
  print(`[lore] exported ${files.size} files to ${target}`);

  return 0;
}

/** Why the target must not be exported into: a client pack groups its lines in folders its floor-collection.yaml names under `groups`, which Lore's template never does, and a collection that cannot be read may be one. */
async function refusalOf(directory: string): Promise<string | undefined> {
  const collectionPath = join(directory, "floor-collection.yaml");

  if (!existsSync(collectionPath)) {
    return undefined;
  }

  const collection = await readCollection(collectionPath);

  if (collection === UNREADABLE) {
    return "has a floor-collection.yaml that cannot be read";
  }

  return Array.isArray(collection?.groups) ? "is a client pack" : undefined;
}

async function readCollection(
  path: string,
): Promise<{ groups?: unknown } | null | typeof UNREADABLE> {
  try {
    return parse(await readFile(path, "utf8"));
  } catch {
    return UNREADABLE;
  }
}

async function writeFiles(directory: string, files: Map<string, string>) {
  await Promise.all(
    [...files].map(async ([path, text]) => {
      await mkdir(dirname(join(directory, path)), { recursive: true });
      await writeFile(join(directory, path), text);
    }),
  );
}

async function emptyExcept(directory: string, kept: Set<string>) {
  await mkdir(directory, { recursive: true });
  const names = await readdir(directory);

  await Promise.all(
    names
      .filter((name) => !kept.has(name))
      .map((name) =>
        rm(join(directory, name), { recursive: true, force: true }),
      ),
  );
}

const isMain = import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  process.exitCode = await packExportMain(process.argv.slice(2), console.log);
}
