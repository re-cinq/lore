// Type-checks the TypeScript examples of the SDK pages and the station-services guide against the built
// package, or those of the folders it is given. Run by the `docs-site` check,
// after the SDK is built.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkExamples } from "./examples.mjs";

const docs = join(
  dirname(fileURLToPath(import.meta.url)),
  "../src/content/docs",
);
const named = process.argv.slice(2);
const { examples, problems } = checkExamples(
  named.length > 0
    ? named
    : [join(docs, "sdk"), join(docs, "station-services")],
);

if (problems.length > 0) {
  console.error(`[lore] examples that do not compile:\n${problems.join("\n")}`);
  process.exit(1);
}

console.log(`[lore] ${examples} TypeScript examples compile against the SDK`);
