import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  lstatSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { BakedBuild } from "../versions/baked-build.js";

/** What `~/.lore/installed.json` holds: the release the laptop's files came from and the files Lore owns there. */
export interface InstalledRecord extends BakedBuild {
  skills: string[];
  bin: string[];
  /** What each skill held when it was installed, by which the refresh tells one the person edited. */
  digests: Record<string, string>;
}

export interface InstallTarget {
  assets: string;
  home: string;
}

const EXECUTABLE = 0o755;
const READABLE = 0o644;
const UNFINISHED = /\.(\d+)\.tmp$/;

/** Copies the package's scripts to `~/.lore/bin` and its skills to `~/.claude/skills`, then records what it wrote. */
export function installPackageFiles(
  target: InstallTarget,
  build: BakedBuild,
): InstalledRecord {
  const skills = installSkills(target);
  const record = {
    ...build,
    skills,
    bin: installBin(target),
    digests: digestsOf(join(target.assets, "skills"), skills),
  };

  writeWhole(
    join(target.home, ".lore/installed.json"),
    `${JSON.stringify(record, null, 2)}\n`,
    READABLE,
  );

  return record;
}

function digestsOf(folder: string, skills: string[]): Record<string, string> {
  return Object.fromEntries(
    skills.map((skill) => [skill, folderDigest(join(folder, skill))]),
  );
}

function installBin({ assets, home }: InstallTarget): string[] {
  const scripts = readdirSync(join(assets, "bin")).sort();

  for (const script of scripts) {
    writeWhole(
      join(home, ".lore/bin", script),
      readFileSync(join(assets, "bin", script)),
      EXECUTABLE,
    );
  }

  return scripts;
}

function installSkills({ assets, home }: InstallTarget): string[] {
  const skills = readdirSync(join(assets, "skills")).sort();

  for (const skill of skills) {
    replaceFolder(
      join(assets, "skills", skill),
      join(home, ".claude/skills", skill),
    );
  }

  return skills;
}

/** Makes `installed` hold exactly the files of `shipped`: a file the release dropped from a skill goes too. */
function replaceFolder(shipped: string, installed: string): void {
  const files = filesUnder(shipped);

  for (const file of files) {
    writeWhole(
      join(installed, file),
      readFileSync(join(shipped, file)),
      READABLE,
    );
  }

  for (const leftover of filesUnder(installed).filter(
    (file) => !files.includes(file) && !isBeingWritten(file),
  )) {
    rmSync(join(installed, leftover), { force: true });
  }
}

/** One hash over the names and contents of a folder's files; a folder that does not exist has the digest of an empty one. */
export function folderDigest(folder: string): string {
  const hash = createHash("sha256");

  for (const file of existsSync(folder) ? settledFilesUnder(folder) : []) {
    hash.update(`${file}\0`).update(readFileSync(join(folder, file)));
  }

  return hash.digest("hex");
}

/** The folder's files in order, without those another adapter is still writing: they are not this one's to read or delete. */
function settledFilesUnder(folder: string): string[] {
  return filesUnder(folder)
    .filter((file) => !UNFINISHED.test(file))
    .sort();
}

/** True for the unfinished file of an adapter that still runs; one a killed adapter left behind is a leftover like any other. */
function isBeingWritten(file: string): boolean {
  const [, writer] = UNFINISHED.exec(file) ?? [];

  if (!writer) {
    return false;
  }

  try {
    process.kill(Number(writer), 0);

    return true;
  } catch {
    return false;
  }
}

function filesUnder(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" }).filter(
    (file) => isFile(join(folder, file)),
  );
}

/** False for a file that went away since the folder was listed: another adapter refreshing at the same moment renames its unfinished files. */
function isFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

/** Written under another name and renamed into place: a hook that reads the file meanwhile sees the old one or the new one, whole. */
function writeWhole(
  path: string,
  content: string | Buffer,
  mode: number,
): void {
  const unfinished = `${path}.${process.pid}.tmp`;

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(unfinished, content, { mode });

  try {
    renameSync(unfinished, path);
  } catch (error) {
    rmSync(unfinished, { force: true });
    throw error;
  }
}
