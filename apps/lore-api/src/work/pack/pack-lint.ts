import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  collectionFilesIn,
  type CollectionFile,
} from "@re-cinq/floor-pipeline";
import { shippedCatalog } from "./production-pack-deps.js";
import { isPackFile, packOverlay, type PackOverlay } from "./pack-loader.js";

/** Stands in for the install's environment: whether a variable is set there is not the pack's to know. */
const ANY_ENVIRONMENT_VARIABLE = new Proxy<Record<string, string | undefined>>(
  {},
  { get: (_variables, name) => `${String(name)}-for-lint` },
);

const USAGE = "usage: pack-lint <pack directory>";

/** The same overlay an apply computes from the pack, run on a local directory: no floor, no network. */
export async function lintPackDirectory(root: string): Promise<PackOverlay> {
  return packOverlay({
    files: await packFilesIn(root),
    shipped: await shippedCatalog(),
    env: ANY_ENVIRONMENT_VARIABLE,
  });
}

/** Prints the refused files and answers the exit code: 0 clean, 1 refused, 2 misuse. */
export async function packLintMain(
  args: string[],
  print: (line: string) => void,
): Promise<number> {
  const [root] = args;

  if (!root) {
    print(USAGE);

    return 2;
  }

  const { refused, counts } = await lintPackDirectory(root);

  for (const { path, reason } of refused) {
    print(`${path}: ${reason}`);
  }

  if (refused.length > 0) {
    return 1;
  }

  print(summaryOf(counts));

  return 0;
}

function summaryOf(counts: PackOverlay["counts"]): string {
  return `pack ok: ${counts.agents} agents, ${counts.pipelines} pipelines, ${counts.extensions} extensions, ${counts.skills} skills`;
}

/** Floor reads the collection's files; Lore adds what its own `skills/` folder holds. */
async function packFilesIn(root: string): Promise<CollectionFile[]> {
  return [...(await collectionFilesIn(root)), ...(await skillFilesIn(root))];
}

async function skillFilesIn(root: string): Promise<CollectionFile[]> {
  const entries = await readdir(join(root, "skills"), {
    recursive: true,
    withFileTypes: true,
  }).catch(() => []);
  const paths = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .map((path) => path.split(sep).join("/"))
    .filter(isPackFile);

  return Promise.all(
    paths.map(async (path) => ({
      path,
      text: await readFile(join(root, path), "utf8"),
    })),
  );
}

const isMain = import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  process.exitCode = await packLintMain(process.argv.slice(2), console.log);
}
