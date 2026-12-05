import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { BakedBuild } from "../versions/baked-build.js";
import {
  folderDigest,
  installPackageFiles,
  type InstallTarget,
  type InstalledRecord,
} from "./install-files.js";

const DEV_VERSION = "0.0.0-dev";
const FILE_NAME = /^[\w@+-][\w.@+-]*$/;
const NOTHING_RECORDED = {
  version: "unknown",
  skills: [],
  bin: [],
  digests: {},
};

type Recorded = Pick<InstalledRecord, "version" | "skills" | "bin" | "digests">;

/** Makes the laptop's scripts and skills those of the release that is starting, when `~/.lore/installed.json` names another one. It never throws: a failed refresh is one line and the adapter starts. */
export function refreshInstalledFiles(
  target: InstallTarget,
  build: BakedBuild | null,
  log: (line: string) => void,
): void {
  if (!build || build.version === DEV_VERSION) {
    return;
  }

  try {
    refresh(target, build, log);
  } catch (error) {
    log(
      `[lore] Could not refresh Lore's scripts and skills to release ${build.version}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function refresh(
  target: InstallTarget,
  build: BakedBuild,
  log: (line: string) => void,
): void {
  const recorded = recordedAt(target.home);

  if (!recorded || !isDue(target, build, recorded)) {
    return;
  }
  const edited = editedSkills(target, recorded);
  const dropped = removeDropped(target, recorded);

  installPackageFiles(target, build);
  [
    ...edited.map(
      (skill) =>
        `Skill ${skill} was edited on this laptop; release ${build.version} ${fateOf(skill, dropped)}`,
    ),
    `Lore's scripts and skills went from release ${recorded.version} to ${build.version}`,
  ].forEach((line) => log(`[lore] ${line}`));
}

function fateOf(skill: string, dropped: string[]): string {
  return dropped.includes(skill)
    ? "no longer ships it and it was deleted"
    : "overwrote it";
}

/** Another release is recorded, and this adapter came with a package to install from. */
function isDue(
  target: InstallTarget,
  build: BakedBuild,
  recorded: Recorded,
): boolean {
  return (
    recorded.version !== build.version &&
    existsSync(join(target.assets, "skills"))
  );
}

/** Null on a laptop with no record, an install from a checkout; a record that cannot be read lists nothing, so the release is installed and nothing is deleted. */
function recordedAt(home: string): Recorded | null {
  const file = join(home, ".lore/installed.json");

  if (!existsSync(file)) {
    return null;
  }

  try {
    return recordedIn(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return NOTHING_RECORDED;
  }
}

function recordedIn(json: unknown): Recorded {
  const { version, skills, bin, digests } = {
    ...NOTHING_RECORDED,
    ...(json as Partial<Record<keyof Recorded, unknown>> | null),
  };

  return {
    version: typeof version === "string" ? version : NOTHING_RECORDED.version,
    skills: namesIn(skills),
    bin: namesIn(bin),
    digests: (digests ?? {}) as Recorded["digests"],
  };
}

/** Only plain file names: the list comes from a file on disk and is joined into a path that is deleted. */
function namesIn(listed: unknown): string[] {
  return Array.isArray(listed)
    ? listed.filter(
        (name): name is string =>
          typeof name === "string" && FILE_NAME.test(name),
      )
    : [];
}

/** The skills whose files are neither those the record's digest was taken from nor those this release ships, which an earlier refresh that stopped half way leaves; a record with no digest for a skill says nothing about it. */
function editedSkills(target: InstallTarget, recorded: Recorded): string[] {
  return recorded.skills.filter((skill) => wasEdited(target, recorded, skill));
}

/** False when the skill cannot be read whole, as when another adapter is deleting it: nothing can be said about it. */
function wasEdited(
  { home, assets }: InstallTarget,
  recorded: Recorded,
  skill: string,
): boolean {
  const installedAs = recorded.digests[skill];

  try {
    const held = folderDigest(join(home, ".claude/skills", skill));

    return (
      typeof installedAs === "string" &&
      held !== installedAs &&
      held !== folderDigest(join(assets, "skills", skill))
    );
  } catch {
    return false;
  }
}

/** Deletes the skills and scripts the record lists and this release no longer ships, before the record is rewritten, so a delete that fails is tried again at the next start; answers those skills. */
function removeDropped(
  { home, assets }: InstallTarget,
  recorded: Recorded,
): string[] {
  const skills = droppedFrom(join(assets, "skills"), recorded.skills);
  const scripts = droppedFrom(join(assets, "bin"), recorded.bin);

  for (const path of [
    ...skills.map((skill) => join(home, ".claude/skills", skill)),
    ...scripts.map((script) => join(home, ".lore/bin", script)),
  ]) {
    rmSync(path, { recursive: true, force: true });
  }

  return skills;
}

function droppedFrom(shippedFolder: string, names: string[]): string[] {
  const shipped = readdirSync(shippedFolder);

  return names.filter((name) => !shipped.includes(name));
}

/** The folder a package's scripts, skills and extension ship in: beside the folder of the running entry file, in the bundle and in a checkout alike. */
export function assetsBeside(entryFolder: string): string {
  return join(entryFolder, "../assets");
}
