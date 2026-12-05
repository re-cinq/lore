import {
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
}

export interface InstallTarget {
  assets: string;
  home: string;
}

const EXECUTABLE = 0o755;
const READABLE = 0o644;

/** Copies the package's scripts to `~/.lore/bin` and its skills to `~/.claude/skills`, then records what it wrote. */
export function installPackageFiles(
  target: InstallTarget,
  build: BakedBuild,
): InstalledRecord {
  const record = {
    ...build,
    skills: installSkills(target),
    bin: installBin(target),
  };

  writeWhole(
    join(target.home, ".lore/installed.json"),
    `${JSON.stringify(record, null, 2)}\n`,
    READABLE,
  );

  return record;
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
    (file) => !files.includes(file),
  )) {
    rmSync(join(installed, leftover));
  }
}

function filesUnder(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" }).filter(
    (file) => lstatSync(join(folder, file)).isFile(),
  );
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
