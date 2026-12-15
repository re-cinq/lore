// A repository's pack is its `.lore/` folder: the organisation pack's file formats under `agents/`, `skills/` and `lines/`. The lines and the skills go through the organisation pack's loader; an agent file holds only what it changes, which that loader has no word for.
import {
  agentFileOf,
  type Environment,
  type Pipeline,
  type Refusal,
} from "@re-cinq/floor-pipeline";
import { BAKED_SKILL_NAMES } from "@re-cinq/lore-shared/agents/baked-skills.js";
import type { PackFile } from "./fetch-pack.js";
import { checkedLines, type LineChecks } from "./repo-line-refusals.js";
import {
  packOverlay,
  skillFileOf,
  type PackOverlay,
  type OverlaySkill,
  type ShippedCatalog,
} from "./pack-loader.js";
import {
  ownAgents,
  placeholderRefusal,
  type AgentFile,
  type FolderFile,
  type OwnAgents,
  type RepoAgent,
} from "./repo-pack-agents.js";

export type { RepoAgent, RepoAgentSource } from "./repo-pack-agents.js";

type PackFolder = "agents" | "skills" | "lines";

const PACK_FILE = /^\.lore\/(agents|skills|lines)\/(.+\.(?:md|ya?ml))$/;
const AGENT_FILE = /^([^/]+?)(\.extra)?\.md$/;
const LINE_FILE =
  /^(?!(?:skills|agent-skills|docs)\/)[^./][^/]*\/(?:assembly-line\.yaml|agents\/[^/]+\.md)$/;
const UNREAD = "Lore does not read this path:";
const UNREAD_AGENT_PATH = `${UNREAD} .lore/agents/ holds <name>.md and <name>.extra.md`;
const UNREAD_LINE_PATH = `${UNREAD} .lore/lines/ holds <line>/assembly-line.yaml and <line>/agents/<name>.md, and no line is named skills, agent-skills or docs`;

/** A file of a repository's pack, read or refused; every other file under `.lore/` keeps its own meaning. */
export function isRepoPackFile(path: string): boolean {
  return PACK_FILE.test(path);
}

export interface RepoPackInput {
  /** Files by their path in the repository. */
  files: readonly PackFile[];
  /** What Lore ships with the organisation pack over it. */
  below: ShippedCatalog;
  /** Lore's values a repository's agent file may name (`REPO_AGENT_LORE_VALUES`); any other key is never read. */
  loreValues: Environment;
  /** The ids of the stations the floor holds, which a new line may name beside the ones its file declares. Left out, a line's stations are not checked: a reader with no floor in reach. */
  floorStations?: ReadonlySet<string>;
}

export interface RepoPackOverlay {
  agents: Map<string, RepoAgent>;
  skills: Map<string, OverlaySkill>;
  pipelines: Pipeline[];
  /** The id of each line in `pipelines`. */
  lineIds: string[];
  /** The lines of `lineIds` named like a line of the layers below: the repository's own versions of those lines. */
  replacingLineIds: string[];
  refused: Refusal[];
}

/** What a repository's `.lore/` folder supplies over the layers below, and each file it refuses with the reason. */
export function repoPackOverlay(input: RepoPackInput): RepoPackOverlay {
  const folder = folderOf(input.files);
  const own = ownAgents(folder.agents, {
    below: input.below.agents,
    loreValues: input.loreValues,
  });
  const rest = linesAndSkills(folder, input, own);
  const linesBelow = input.below.pipelines;

  return {
    agents: own.agents,
    skills: rest.skills,
    pipelines: rest.pipelines,
    lineIds: rest.lineIds,
    replacingLineIds: rest.lineIds.filter((id) => linesBelow.includes(id)),
    refused: [...folder.unread, ...own.refused, ...rest.refused].sort(
      (left, right) => left.path.localeCompare(right.path),
    ),
  };
}

interface PackFolderFiles {
  /** The agent files of `.lore/agents/`, then those of the line folders. */
  agents: AgentFile[];
  lines: FolderFile[];
  skills: FolderFile[];
  unread: Refusal[];
}

function folderOf(files: readonly PackFile[]): PackFolderFiles {
  const top = filesUnder(files, "agents");
  const inLines = filesUnder(files, "lines");
  const read = inLines.filter((file) => LINE_FILE.test(file.path));

  return {
    agents: [
      ...top.flatMap((file) => agentFile(file, AGENT_FILE.exec(file.path))),
      ...read.flatMap((file) => agentFile(file, agentFileMatch(file.path))),
    ],
    lines: read.filter((file) => agentFileOf(file.path) === undefined),
    skills: filesUnder(files, "skills").map(inSkillsFolder),
    unread: [
      ...unreadIn(top, AGENT_FILE, UNREAD_AGENT_PATH),
      ...unreadIn(inLines, LINE_FILE, UNREAD_LINE_PATH),
    ],
  };
}

function filesUnder(
  files: readonly PackFile[],
  folder: PackFolder,
): FolderFile[] {
  return files.flatMap((file) => {
    const match = PACK_FILE.exec(file.path);

    return match?.[1] === folder
      ? [{ path: match[2], text: file.text, inRepo: file.path }]
      : [];
  });
}

const AGENT_OF_FOLDER: Partial<
  Record<string, (inside: string) => string | undefined>
> = {
  agents: (inside) => AGENT_FILE.exec(inside)?.[1],
  lines: (inside) => agentFileOf(inside)?.agent,
};

/** The agent a file of `.lore/agents/` (`<name>.md`, `<name>.extra.md`) or of a line folder (`.lore/lines/<line>/agents/<name>.md`) is for. */
export function agentOfRepoFile(path: string): string | undefined {
  const [, folder, inside] = PACK_FILE.exec(path) ?? [];

  return AGENT_OF_FOLDER[folder]?.(inside);
}

/** The line folder a file of `.lore/lines/` sits in. */
export function lineOfRepoFile(path: string): string | undefined {
  const [, folder, inside] = PACK_FILE.exec(path) ?? [];

  return folder === "lines" ? inside.split("/")[0] : undefined;
}

/** The skill a `.lore/skills/<name>.md` file is for, valid name or not. */
export function skillOfRepoFile(path: string): string | undefined {
  const [, folder, inside] = PACK_FILE.exec(path) ?? [];

  return folder === "skills" ? skillFileOf(`skills/${inside}`) : undefined;
}

/** The same two groups `AGENT_FILE` gives, for an agent file in a line folder. */
function agentFileMatch(path: string): RegExpExecArray | null {
  return AGENT_FILE.exec(path.replace(/^[^/]+\/agents\//, ""));
}

function agentFile(
  file: FolderFile,
  match: RegExpExecArray | null,
): AgentFile[] {
  return match
    ? [{ ...file, agent: match[1], isExtension: Boolean(match[2]) }]
    : [];
}

function inSkillsFolder(file: FolderFile): FolderFile {
  return { ...file, path: `skills/${file.path}` };
}

function unreadIn(files: FolderFile[], read: RegExp, reason: string) {
  return files
    .filter((file) => !read.test(file.path))
    .map((file) => ({ path: file.inRepo, reason }));
}

/** The lines and the skills, read by the organisation pack's loader at the paths it knows, filled in from no environment, and refused under their paths in the repository. */
function linesAndSkills(
  folder: PackFolderFiles,
  { below, floorStations }: RepoPackInput,
  own: OwnAgents,
) {
  const unreadable = unreadableOf(folder);
  const read = readableOf(folder, unreadable);
  const overlay = packOverlay({
    files: read,
    env: {},
    shipped: { ...below, agents: withOwn(below, own) },
  });

  return withCheckedLines(
    overlay,
    { unreadable, read },
    { floorStations, linesBelow: below.pipelines },
  );
}

function withCheckedLines(
  overlay: PackOverlay,
  files: { unreadable: Refusal[]; read: FolderFile[] },
  checks: LineChecks,
) {
  const lines = checkedLines(overlay.pipelines, checks);

  return {
    ...overlay,
    pipelines: lines.accepted,
    lineIds: lines.accepted.map((pipeline) => pipeline.line?.id ?? ""),
    refused: [
      ...files.unreadable,
      ...inRepository(overlay.refused, files.read),
      ...lines.refused,
    ],
  };
}

function readableOf(folder: PackFolderFiles, unreadable: Refusal[]) {
  return [...folder.lines, ...folder.skills].filter(
    (file) => !unreadable.some((refusal) => refusal.path === file.inRepo),
  );
}

/** The files Lore refuses before it reads them: a placeholder of Lore's environment, a skill built into the agents. */
function unreadableOf(folder: PackFolderFiles) {
  return [
    ...folder.lines.flatMap(placeholderIn),
    ...folder.skills.flatMap(bakedSkillRefusal),
  ];
}

function bakedSkillRefusal(file: FolderFile): Refusal[] {
  const name = skillFileOf(file.path);

  return name !== undefined && BAKED_SKILL_NAMES.has(name)
    ? [
        {
          path: file.inRepo,
          reason: `${name} is built into Lore's agents and a repository cannot replace it: choose another name`,
        },
      ]
    : [];
}

function placeholderIn(file: FolderFile): Refusal[] {
  const reason = placeholderRefusal(file.text);

  return reason === undefined ? [] : [{ path: file.inRepo, reason }];
}

/** The agents a line can name: the layers below, with this repository's own over them. */
function withOwn(
  below: ShippedCatalog,
  own: OwnAgents,
): ShippedCatalog["agents"] {
  return new Map([
    ...below.agents,
    ...[...own.agents].map(([name, agent]) => [name, agent.settings] as const),
  ]);
}

function inRepository(refused: Refusal[], read: FolderFile[]): Refusal[] {
  return refused.map((refusal) => ({
    ...refusal,
    path:
      read.find((file) => file.path === refusal.path)?.inRepo ?? refusal.path,
  }));
}
