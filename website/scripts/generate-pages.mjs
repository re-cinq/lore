// Writes the pages the site makes from the repository's guides (see pages.mjs).
// Run by `npm run build` and `npm run dev`; the written pages are git-ignored.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PAGES, buildPages, privateNamesIn } from "./pages.mjs";

const website = join(dirname(fileURLToPath(import.meta.url)), "..");
const repository = join(website, "..");
const docs = join(website, "src/content/docs");

function read(path) {
  return readFileSync(path, "utf8");
}

/** Every Markdown page under the site's docs folder, written by hand or by this script. */
function pagesOnDisk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      return pagesOnDisk(path);
    }

    return /\.mdx?$/.test(entry.name) ? [path] : [];
  });
}

const guides = new Map(
  [...new Set(PAGES.map((page) => page.source))].map((source) => [
    source,
    read(join(repository, source)),
  ]),
);

/** The pages, or the end of the build with the reason when a guide cannot be read. */
function builtPages() {
  try {
    return buildPages(PAGES, guides);
  } catch (error) {
    console.error(`[lore] ${error.message}`);

    return process.exit(1);
  }
}

for (const page of builtPages()) {
  const path = join(docs, page.out);

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, page.text);
  console.log(`[lore] wrote ${page.out}`);
}

const leaks = pagesOnDisk(docs).flatMap((path) =>
  privateNamesIn(read(path)).map((name) => `${path}: ${name}`),
);

if (leaks.length > 0) {
  console.error(`[lore] private names on a public page:\n${leaks.join("\n")}`);
  process.exit(1);
}
