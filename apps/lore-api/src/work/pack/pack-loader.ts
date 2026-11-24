// A pack is a floor collection plus Lore's `skills/` folder: floor's collectionOverlay reads the lines, agents and extensions; the skills are Lore's own.
import {
  agentFileOf,
  attempt,
  collectionOverlay,
  isCollectionFile,
  type CollectionOverlay,
  type CollectionOverlayInput,
  type Refusal,
  type ShippedCatalog as CollectionCatalog,
} from "@re-cinq/floor-pipeline";
import { LORE_HOST_KEYS, parseAgentDefaultFile } from "@re-cinq/lore-shared";
import type { SkillFile } from "@re-cinq/lore-shared/agent-defaults/skill-file.js";
import {
  skillFileOf,
  skillsOverlay,
  type OverlaySkill,
} from "./pack-skills.js";

export type {
  AgentSource,
  OverlayAgent,
  Refusal,
} from "@re-cinq/floor-pipeline";
export {
  skillFileOf,
  type OverlaySkill,
  type SkillSource,
} from "./pack-skills.js";

export interface ShippedCatalog extends CollectionCatalog {
  /** The catalogue skills Lore ships, by name. */
  skills: ReadonlyMap<string, SkillFile>;
}

export interface PackOverlayInput extends Omit<
  CollectionOverlayInput,
  "shipped" | "hostKeys"
> {
  shipped: ShippedCatalog;
}

export interface PackOverlay extends Omit<CollectionOverlay, "counts"> {
  /** The id of each line in `pipelines`. */
  lineIds: string[];
  skills: Map<string, OverlaySkill>;
  counts: CollectionOverlay["counts"] & { skills: number };
}

const SKILLS_FOLDER_FILE = /^skills\/.+\.(md|ya?ml)$/;

/** A file the pack reads or refuses: a collection file, or one under `skills/`. */
export function isPackFile(path: string): boolean {
  return isCollectionFile(path) || SKILLS_FOLDER_FILE.test(path);
}

const UNREAD_SKILL_PATH =
  "Lore does not read this path: skills/ holds <name>.md";

/** What Lore ships and what the pack supplies, combined: computed in memory, with no floor in reach. */
export function packOverlay(input: PackOverlayInput): PackOverlay {
  const collection = checkedCollection(input);
  const skillsSet = packSkills(input);

  return {
    ...collection,
    lineIds: collection.pipelines.map((pipeline) => pipeline.line?.id ?? ""),
    skills: skillsSet.skills,
    refused: byPath([...collection.refused, ...skillsSet.refused]),
    counts: { ...collection.counts, skills: skillsSet.skills.size },
  };
}

/** Floor's overlay of the lines, agents and extensions, less each agent whose file fails Lore's own check. */
function checkedCollection(input: PackOverlayInput): CollectionOverlay {
  const collection = collectionOverlay({
    ...input,
    files: input.files.filter((file) => isCollectionFile(file.path)),
    hostKeys: LORE_HOST_KEYS,
  });
  const unfit = acceptedBy(collection, input.files).flatMap(loreRefusalOf);
  const unfitAgents = new Set(
    unfit.map((refusal) => agentFileOf(refusal.path)?.agent),
  );
  const agents = new Map(
    [...collection.agents].filter(([name]) => !unfitAgents.has(name)),
  );

  return {
    ...collection,
    agents,
    refused: [...collection.refused, ...unfit],
    counts: { ...collection.counts, agents: agents.size },
  };
}

function acceptedBy(
  collection: CollectionOverlay,
  files: PackOverlayInput["files"],
) {
  return files.filter(
    (file) => !collection.refused.some((refusal) => refusal.path === file.path),
  );
}

/** Lore's own check of an agent file floor accepted: its two host keys and the catalogue's `config`, which floor keeps open. */
function loreRefusalOf(file: PackOverlayInput["files"][number]): Refusal[] {
  const agentFile = agentFileOf(file.path);

  if (!agentFile || agentFile.isExtension) {
    return [];
  }
  const result = attempt(file.path, () =>
    parseAgentDefaultFile(agentFile.agent, file.text),
  );

  return "refusal" in result
    ? [
        {
          path: file.path,
          reason: `${agentFile.agent}.md: ${result.refusal.reason}`,
        },
      ]
    : [];
}

/** The pack's `skills/` folder, which floor leaves to its host: each `<name>.md` read, anything else refused. */
function packSkills({ files, shipped }: PackOverlayInput) {
  const skillFiles = files.filter((file) => SKILLS_FOLDER_FILE.test(file.path));
  const { skills, refused } = skillsOverlay({ files: skillFiles, shipped });
  const unread = skillFiles
    .filter((file) => skillFileOf(file.path) === undefined)
    .map((file) => ({ path: file.path, reason: UNREAD_SKILL_PATH }));

  return { skills, refused: [...refused, ...unread] };
}

function byPath(refused: Refusal[]): Refusal[] {
  return refused.sort((a, b) => a.path.localeCompare(b.path));
}
