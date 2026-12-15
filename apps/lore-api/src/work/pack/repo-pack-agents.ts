// The agents of a repository's pack: the organisation pack's agent file, except that a file holds only what it changes and is filled in from no environment.
import {
  agentConfigSchema,
  attempt,
  extendedPrompt,
  floorSettingsOf,
  placeholdersIn,
  readAgentFile,
  settingsWithEnvironment,
  type AgentFileSettings,
  type Environment,
  type Refusal,
  type ShippedAgents,
} from "@re-cinq/floor-pipeline";
import { LORE_HOST_KEYS, parseAgentDefaultFile } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { PackFile } from "./fetch-pack.js";

/** `override` changes an agent the layers below supply, `extension` appends to its prompt, `new` is an agent of this repository alone. */
export type RepoAgentSource = "override" | "extension" | "new";

export interface RepoAgent {
  source: RepoAgentSource;
  /** The file that names the agent, from the repository's root. */
  path: string;
  /** What the file sets and nothing else; an extension sets nothing. */
  sets: Partial<AgentFileSettings>;
  /** The agent as this repository's runs get it: `sets` over the layers below, per field and per `config` key, the placeholders of the layers below not yet filled in. */
  settings: AgentFileSettings;
}

/** A file of `.lore/`: `path` from the folder that holds it, `inRepo` from the repository's root. */
export interface FolderFile extends PackFile {
  inRepo: string;
}

/** An agent file of `.lore/agents/` or of a line folder. */
export interface AgentFile extends FolderFile {
  agent: string;
  isExtension: boolean;
}

/** What an agent file is read over: the agents of the layers below, and Lore's values it may name. */
export interface AgentLayers {
  below: ShippedAgents;
  loreValues: Environment;
}

export interface OwnAgents {
  agents: Map<string, RepoAgent>;
  refused: Refusal[];
}

const NEW_AGENT_NEEDS = ["image", "timeout_minutes", "prompt"] as const;

/** The values of Lore's environment a repository's agent file may name: what the shipped agents name to reach Lore, none of them a secret. Every other name stays refused. */
export const REPO_AGENT_LORE_VALUES = [
  "LORE_AGENT_IMAGE",
  "LORE_MCP_URL",
  "LORE_SKILLS_URL",
  "LORE_COMMIT_AUTHOR_NAME",
  "LORE_COMMIT_AUTHOR_EMAIL",
] as const;

const NAMED_LORE_VALUES = REPO_AGENT_LORE_VALUES.map((name) => `\${${name}}`);
const LORE_VALUES_LIST = `${NAMED_LORE_VALUES.slice(0, -1).join(", ")} and ${NAMED_LORE_VALUES.at(-1)}`;

/** Why a repository file cannot name `${NAME}`: the organisation pack fills it from Lore's own environment, which holds what no repository may read. */
export function placeholderRefusal(text: string): string | undefined {
  const name = placeholdersIn(text).at(0);

  return name === undefined
    ? undefined
    : `\${${name}} is filled in from Lore's own environment, which a repository file cannot read: write the value itself`;
}

/** What the agent files set, the first to name an agent winning; a full file goes before an extension of the same agent, so the extension is the one refused. `loreValues` fills the names of `REPO_AGENT_LORE_VALUES`, and only those. */
export function ownAgents(files: AgentFile[], layers: AgentLayers): OwnAgents {
  const own: OwnAgents = { agents: new Map(), refused: [] };
  const setBy = new Map<string, string>();
  const ordered = files.toSorted(
    (left, right) => Number(left.isExtension) - Number(right.isExtension),
  );

  for (const file of ordered) {
    const result = attempt(file.inRepo, () => agentOf(file, layers, setBy));

    if ("refusal" in result) {
      own.refused.push(result.refusal);
      continue;
    }
    own.agents.set(file.agent, result.made);
    setBy.set(file.agent, file.inRepo);
  }

  return own;
}

function agentOf(
  file: AgentFile,
  layers: AgentLayers,
  setBy: Map<string, string>,
): RepoAgent {
  enforceTrue(
    !setBy.has(file.agent),
    Error,
    `${file.agent} is already set by ${setBy.get(file.agent)}`,
  );
  const base = layers.below.get(file.agent);

  return file.isExtension
    ? extension(file, base)
    : definition(file, base, layers.loreValues);
}

function extension(
  file: AgentFile,
  base: AgentFileSettings | undefined,
): RepoAgent {
  enforceTrue(
    base !== undefined,
    Error,
    `an extension needs an agent to extend, and nothing below this repository supplies ${file.agent}`,
  );
  const prompt = extendedPrompt(base.prompt ?? "", file.text);

  return {
    source: "extension",
    path: file.inRepo,
    sets: {},
    settings: { ...base, prompt },
  };
}

function definition(
  file: AgentFile,
  base: AgentFileSettings | undefined,
  loreValues: Environment,
): RepoAgent {
  parseAgentDefaultFile(file.agent, file.text);
  const written = readAgentFile(file.agent, file.text, LORE_HOST_KEYS);
  const sets = withLoreValues(floorSettingsOf(written), loreValues);

  enforceFloorConfig(sets.config);

  return { path: file.inRepo, ...layered(file.agent, sets, base) };
}

/** The settings with each `${NAME}` of `REPO_AGENT_LORE_VALUES` filled in from Lore's values; any other name, or one this install does not set, refuses the file. The prompt is text and is never filled. */
function withLoreValues(
  sets: AgentFileSettings,
  loreValues: Environment,
): AgentFileSettings {
  const named = placeholdersIn(JSON.stringify(setOf(sets, null)));

  enforceLoreValues(named, loreValues);

  return named.length === 0
    ? sets
    : settingsWithEnvironment(sets, loreValuesOf(loreValues));
}

function enforceLoreValues(named: string[], loreValues: Environment): void {
  const unknown = named.find((name) => !isLoreValue(name));

  enforceTrue(
    unknown === undefined,
    Error,
    `\${${unknown}} is not a value Lore fills into a repository's agent file, which may name only ${LORE_VALUES_LIST}: write the value itself`,
  );
  const unset = named.find((name) => !loreValues[name]);

  enforceTrue(
    unset === undefined,
    Error,
    `\${${unset}} is not set on this Lore install, so Lore has no value to fill in`,
  );
}

function isLoreValue(name: string): boolean {
  return (REPO_AGENT_LORE_VALUES as readonly string[]).includes(name);
}

function loreValuesOf(env: Environment): Environment {
  return Object.fromEntries(
    REPO_AGENT_LORE_VALUES.map((name) => [name, env[name]]),
  );
}

/** The floor checks a config only when it stores the agent, after the merge; checked here, the pull request's check names the mistake before it. */
function enforceFloorConfig(config: AgentFileSettings["config"]): void {
  const { error } = agentConfigSchema.safeParse(config ?? {});
  const issues = error?.issues ?? [];
  const problems = issues.map(
    (issue) => `config.${issue.path.join(".")}: ${issue.message}`,
  );

  enforceTrue(problems.length === 0, Error, problems.join("; "));
}

function layered(
  agent: string,
  sets: AgentFileSettings,
  base: AgentFileSettings | undefined,
): Omit<RepoAgent, "path"> {
  return base
    ? {
        source: "override",
        sets: setOf(sets, sets.prompt),
        settings: over(base, sets),
      }
    : { source: "new", sets, settings: whole(agent, sets) };
}

/** The settings with `prompt` only when there is one: a file with no body sets no prompt, and the one below is inherited. */
function setOf(
  sets: AgentFileSettings,
  prompt: string | null,
): Partial<AgentFileSettings> {
  const { prompt: _body, ...settings } = sets;

  return prompt === null ? settings : { ...settings, prompt };
}

/** The floor's own merge of a variant: the file wins per field, and per key inside `config`. */
function over(base: AgentFileSettings, sets: AgentFileSettings) {
  const merged = { ...base, ...setOf(sets, sets.prompt) };

  return base.config || sets.config
    ? { ...merged, config: { ...base.config, ...sets.config } }
    : merged;
}

/** An agent nothing below supplies has nothing to inherit, so its file is a full definition. */
function whole(agent: string, sets: AgentFileSettings): AgentFileSettings {
  for (const field of NEW_AGENT_NEEDS) {
    enforceTrue(
      Boolean(sets[field]),
      Error,
      `${agent} has no ${field}, and an agent nothing below this repository supplies needs a prompt, an image and timeout_minutes`,
    );
  }

  return sets;
}
