import { parse, stringify } from "yaml";
import { COLLECTION_SETTINGS_FILE } from "@re-cinq/floor-pipeline";
import { LORE_HOST_KEYS } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

export interface NamedText {
  name: string;
  text: string;
}

export interface PackExportSources {
  lines: NamedText[];
  agents: NamedText[];
  skills: NamedText[];
  agentSkills: { path: string; text: string }[];
  templates: { readme: string; setup: string; customStations: string };
}

/** Tells floor which frontmatter keys of an agent file are Lore's own. */
const COLLECTION_SETTINGS = fileOf(
  COLLECTION_SETTINGS_FILE,
  stringify({ host_keys: [...LORE_HOST_KEYS] }),
);

interface LineAgents {
  line: string;
  agents: string[];
}

/** The files of the Lore pack: every shipped line with the agents it names, the catalogue skills, the baked skills and hooks, and the README and setup guide as their templates. */
export function packExport(sources: PackExportSources): Map<string, string> {
  const lines = linesWithAgents(sources.lines);

  return new Map([
    ...sources.lines.map(({ name, text }) =>
      fileOf(`${name}/assembly-line.yaml`, text),
    ),
    ...agentFiles(lines, sources.agents),
    ...sources.skills.map(({ name, text }) =>
      fileOf(`skills/${name}.md`, text),
    ),
    ...sources.agentSkills.map(({ path, text }) =>
      fileOf(`agent-skills/${path}`, text),
    ),
    COLLECTION_SETTINGS,
    fileOf("README.md", sources.templates.readme),
    fileOf("docs/setup.md", sources.templates.setup),
    fileOf("docs/custom-stations-service.md", sources.templates.customStations),
  ]);
}

function fileOf(path: string, text: string): [string, string] {
  return [path, text];
}

function agentFiles(
  lines: LineAgents[],
  agents: NamedText[],
): [string, string][] {
  return [...agentPlacement(lines)].map(([agent, line]) =>
    fileOf(`${line}/agents/${agent}.md`, textOfAgent(agents, agent)),
  );
}

function linesWithAgents(lines: NamedText[]): LineAgents[] {
  return lines
    .map(({ name, text }) => ({ line: name, agents: agentsNamedBy(text) }))
    .sort((a, b) => a.line.localeCompare(b.line));
}

function agentsNamedBy(lineText: string): string[] {
  const document = parse(lineText) as {
    stations?: Record<string, { agent_definition?: string }> | null;
  };
  const named = Object.values(document.stations ?? {}).flatMap((station) =>
    station.agent_definition ? [station.agent_definition] : [],
  );

  return [...new Set(named)];
}

/** An agent goes under the alphabetically first line that names it, so it appears once. */
function agentPlacement(lines: LineAgents[]): Map<string, string> {
  const placement = new Map<string, string>();
  const namings = lines.flatMap(({ line, agents }) =>
    agents.map((agent) => ({ line, agent })),
  );

  for (const { line, agent } of namings) {
    if (!placement.has(agent)) {
      placement.set(agent, line);
    }
  }

  return placement;
}

function textOfAgent(agents: NamedText[], name: string): string {
  const agent = agents.find((candidate) => candidate.name === name);

  enforceTrue(
    agent,
    Error,
    `a line names agent ${name}, which Lore ships no file for`,
  );

  return agent.text;
}
