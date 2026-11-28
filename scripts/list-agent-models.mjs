#!/usr/bin/env node
// Count the agent definitions per model, from the top-level `model:` key of each file's frontmatter.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const defaultDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "libs/shared/src/agent-defaults",
);

export function agentModelCounts(dir) {
  const counts = new Map();
  const definitions = readdirSync(dir, { withFileTypes: true }).filter(
    (entry) => entry.isFile() && entry.name.endsWith(".md"),
  );

  for (const { name } of definitions) {
    const frontmatter = readFileSync(join(dir, name), "utf8").split(
      /^---\s*$/m,
    )[1];
    const model = frontmatter?.match(/^model:\s*(\S+)\s*$/m)?.[1];

    if (model) {
      counts.set(model, (counts.get(model) ?? 0) + 1);
    }
  }

  return [...counts]
    .map(([model, agents]) => ({ model, agents }))
    .sort((a, b) => b.agents - a.agents || a.model.localeCompare(b.model));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const { model, agents } of agentModelCounts(
    process.argv[2] ?? defaultDir,
  )) {
    console.log(`${model}\t${agents}`);
  }
}
