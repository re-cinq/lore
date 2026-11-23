import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { packExport } from "./pack-export.js";
import { packExportSourcesOfCheckout } from "./pack-export-sources.js";

const USAGE = "usage: pack-export <target directory>";

/** What a pack repository holds that is not generated: its Git data, its own checks, its licence. */
const KEPT_IN_TARGET = new Set([".git", ".github", ".gitignore", "LICENSE"]);

/** Writes the export into the target, first removing everything but what the repository keeps. Answers the exit code: 0 written, 2 misuse. */
export async function packExportMain(
  args: string[],
  print: (line: string) => void,
): Promise<number> {
  const [target] = args;

  if (!target) {
    print(USAGE);

    return 2;
  }

  const files = packExport(await packExportSourcesOfCheckout());

  await emptyExcept(target, KEPT_IN_TARGET);
  await Promise.all(
    [...files].map(async ([path, text]) => {
      await mkdir(dirname(join(target, path)), { recursive: true });
      await writeFile(join(target, path), text);
    }),
  );
  print(`[lore] exported ${files.size} files to ${target}`);

  return 0;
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
