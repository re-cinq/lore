import type { Refusal } from "@re-cinq/floor-pipeline";
import type { RepoPackSync } from "@re-cinq/lore-shared/models/repo-pack-sync.js";
import type { RepoSkillsPort } from "@re-cinq/lore-shared/project/skills/skill-defs-port.js";
import { sameSkill } from "./apply-skills.js";
import { skillOfRepoFile, type RepoPackOverlay } from "./repo-pack-loader.js";

export interface SkillsLeftBehind {
  removed: string[];
  /** Skills whose file is refused now: their rows stay as they were and stay listed. */
  kept: string[];
}

/** Only a skill the last sync listed is ours to remove: a row the sync never listed was written by someone else. */
export function skillsLeftBehind(
  previous: RepoPackSync | null,
  overlay: RepoPackOverlay,
  refused: Refusal[],
): SkillsLeftBehind {
  const refusedNames = new Set(
    refused.flatMap((file) => skillOfRepoFile(file.path) ?? []),
  );
  const absent = (previous?.skills ?? []).filter(
    (name) => !overlay.skills.has(name),
  );

  return {
    removed: absent.filter((name) => !refusedNames.has(name)),
    kept: absent.filter((name) => refusedNames.has(name)),
  };
}

export async function writeSkills(
  skills: RepoSkillsPort,
  repo: string,
  wanted: RepoPackOverlay["skills"],
): Promise<string[]> {
  const entries = [...wanted.values()].map(({ skill }) => skill);
  const held = await Promise.all(
    entries.map((skill) => skills.repoSkill(repo, skill.name)),
  );
  const differing = entries.filter((skill, index) => {
    const row = held[index];

    return !row || !sameSkill(row, skill);
  });

  await Promise.all(differing.map((skill) => skills.putRepoSkill(repo, skill)));

  return differing.map((skill) => `skill/${skill.name}`);
}

export async function removeSkills(
  skills: RepoSkillsPort,
  repo: string,
  names: string[],
): Promise<string[]> {
  const held = await Promise.all(
    names.map((name) => skills.repoSkill(repo, name)),
  );
  const present = names.filter((_, index) => held[index]);

  await Promise.all(present.map((name) => skills.deleteRepoSkill(repo, name)));

  return present.map((name) => `removed-skill/${name}`);
}
