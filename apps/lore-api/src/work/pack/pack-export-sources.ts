import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFloorPipelineFiles } from "../floor/seed-floor-pipelines.js";
import type { NamedText, PackExportSources } from "./pack-export.js";

const CHECKOUT = fileURLToPath(new URL("../../../../../", import.meta.url));
const AGENT_DEFAULTS = join(CHECKOUT, "libs/shared/src/agent-defaults");
const AGENT_SKILLS = join(CHECKOUT, "apps/mcp-server/agent-skills");

/** What Lore ships, read from this checkout as the files themselves. */
export async function packExportSourcesOfCheckout(): Promise<PackExportSources> {
  const [lines, agents, skills, agentSkills, templates] = await Promise.all([
    readFloorPipelineFiles().then((files) =>
      files.map(({ name, text }) => ({
        name: basename(name, ".yaml"),
        text,
      })),
    ),
    markdownIn(AGENT_DEFAULTS),
    markdownIn(join(AGENT_DEFAULTS, "skills")),
    filesUnder(AGENT_SKILLS),
    readTemplates(),
  ]);

  return { lines, agents, skills, agentSkills, templates };
}

async function markdownIn(directory: string): Promise<NamedText[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort();

  return Promise.all(
    names.map(async (file) => ({
      name: basename(file, ".md"),
      text: await readFile(join(directory, file), "utf8"),
    })),
  );
}

async function filesUnder(root: string) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const paths = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .sort();

  return Promise.all(
    paths.map(async (path) => ({
      path,
      text: await readFile(join(root, path), "utf8"),
    })),
  );
}

const EXPORT_TEMPLATE = fileURLToPath(
  new URL("./export-template/", import.meta.url),
);

async function readTemplates(): Promise<PackExportSources["templates"]> {
  const [readme, setup, customStations] = await Promise.all([
    readFile(join(EXPORT_TEMPLATE, "README.md"), "utf8"),
    readFile(join(EXPORT_TEMPLATE, "docs/setup.md"), "utf8"),
    readFile(join(EXPORT_TEMPLATE, "docs/custom-stations-service.md"), "utf8"),
  ]);

  return { readme, setup, customStations };
}
