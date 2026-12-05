import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SetupContext } from "./setup.js";

const END_OF_CALL = "--end--";

/** A laptop in a temporary folder: a home, a PATH of commands that record how they were called, a Node folder and a package's assets. */
export interface TestLaptop {
  context: SetupContext;
  said: string[];
  asked: string[];
  bin: string;
  nodeBin: string;
  /** Puts a command on the PATH that records its arguments and exits with `status`. */
  command: (name: string, status?: number) => void;
  /** The argument lists `name` was called with, in order. */
  callsOf: (name: string) => string[][];
  gitConfig: (key: string) => string;
  setGitConfig: (key: string, value: string) => void;
  remove: () => void;
}

export function testLaptop(): TestLaptop {
  const folders = laptopFolders();
  const said: string[] = [];
  const asked: string[] = [];
  const command = (name: string, status = 0) =>
    writeRecorder(join(folders.bin, name), join(folders.calls, name), status);

  command("claude");

  return {
    context: contextOf(folders, said, asked),
    said,
    asked,
    bin: folders.bin,
    nodeBin: folders.nodeBin,
    command,
    callsOf: (name) => callsIn(join(folders.calls, name)),
    gitConfig: (key) => gitConfigOf(folders.home, key),
    setGitConfig: (key, value) => setGitConfigOf(folders.home, key, value),
    remove: () => rmSync(folders.root, { recursive: true, force: true }),
  };
}

interface LaptopFolders {
  root: string;
  home: string;
  bin: string;
  nodeBin: string;
  assets: string;
  calls: string;
}

function laptopFolders(): LaptopFolders {
  const root = mkdtempSync(join(tmpdir(), "lore-setup-"));
  const folders = {
    root,
    home: join(root, "home"),
    bin: join(root, "bin"),
    nodeBin: join(root, "node/bin"),
    assets: join(root, "package/assets"),
    calls: join(root, "calls"),
  };

  Object.values(folders).forEach((folder) =>
    mkdirSync(folder, { recursive: true }),
  );
  writeAssets(folders.assets);
  symlinkSync(realGit(), join(folders.bin, "git"));
  ["node", "npx", "npm"].forEach((name) =>
    writeRecorder(join(folders.nodeBin, name), join(folders.calls, name), 0),
  );

  return folders;
}

function contextOf(
  folders: LaptopFolders,
  said: string[],
  asked: string[],
): SetupContext {
  return {
    home: folders.home,
    args: [],
    cwd: folders.root,
    env: { PATH: folders.bin },
    nodePath: join(folders.nodeBin, "node"),
    nodeVersion: "22.23.2",
    assets: folders.assets,
    build: { version: "2.4.0", commit: "feed123" },
    patienceMs: 10_000,
    ask: (question) => Promise.resolve(asked.push(question)).then(() => ""),
    say: (line) => said.push(line),
  };
}

function writeAssets(assets: string): void {
  const files: Record<string, string> = {
    "bin/lore-mcp": "#!/bin/bash\necho launcher\n",
    "bin/lore-statusline.sh": "#!/bin/bash\necho statusline\n",
    "skills/lore-help/SKILL.md": "# lore-help 2.4.0\n",
    "skills/lore-pr/SKILL.md": "# lore-pr 2.4.0\n",
    "skills/lore-pr/notes/example.md": "an example\n",
    "lore-vscode.vsix": "PK the extension",
  };

  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(assets, file)), { recursive: true });
    writeFileSync(join(assets, file), content);
  }
}

function realGit(): string {
  return execFileSync("which", ["git"], { encoding: "utf8" }).trim();
}

function writeRecorder(path: string, calls: string, status: number): void {
  writeFileSync(
    path,
    `#!/bin/sh\nprintf '%s\\n' "$@" '${END_OF_CALL}' >> '${calls}'\nexit ${status}\n`,
  );
  chmodSync(path, 0o755);
}

function callsIn(file: string): string[][] {
  if (!existsSync(file)) {
    return [];
  }

  return readFileSync(file, "utf8")
    .split(`${END_OF_CALL}\n`)
    .slice(0, -1)
    .map((call) => call.split("\n").slice(0, -1));
}

function gitConfigOf(home: string, key: string): string {
  try {
    return execFileSync("git", ["config", "--global", key], {
      env: { PATH: process.env.PATH, HOME: home },
      encoding: "utf8",
    }).trim();
  } catch {
    return "";
  }
}

function setGitConfigOf(home: string, key: string, value: string): void {
  execFileSync("git", ["config", "--global", key, value], {
    env: { PATH: process.env.PATH, HOME: home },
  });
}
