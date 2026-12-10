import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { descriptorsFromVitestModules } from "../../dist/domain/spec-trace/trace-descriptors.js";
import { createTraceVitest } from "./trace-vitest.mjs";

// Usage: list-worker.mjs <repo root> <package> <scope> <out.json> [files.json]
// files.json, when given, holds the repo-relative test files to collect; the
// package's other tests are left out.
const [root, pkg, scope, output, filesPath] = process.argv.slice(2);
const vitest = await createTraceVitest(root, pkg);

try {
  const relevant = await vitest.getRelevantTestSpecifications([scope]);
  // By module id, as trace-worker.mjs selects: a filter is a pattern, and
  // web-ui's `[id]` directories read as a character class that matches nothing.
  const wanted = filesPath
    ? new Set(
        JSON.parse(readFileSync(filesPath, "utf-8")).map((file) =>
          join(root, file),
        ),
      )
    : null;
  const specifications = wanted
    ? relevant.filter((spec) => wanted.has(spec.moduleId))
    : relevant;
  const run = await vitest.collectTests(specifications);

  if (
    run.unhandledErrors.length ||
    run.testModules.some((module) => module.errors().length)
  ) {
    throw new Error("Vitest could not collect the complete test modules");
  }

  writeFileSync(
    output,
    JSON.stringify(
      descriptorsFromVitestModules(run.testModules, {
        pkg,
        executed: false,
      }),
    ),
  );
} finally {
  await vitest.close();
}
