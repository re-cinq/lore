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
import { join } from "node:path";
import { writeFiles } from "../work/install/test-files.js";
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
  /** Puts a command on the PATH that fails only when its second argument is `subcommand`. */
  commandFailingOn: (name: string, subcommand: string) => void;
  /** Puts a command on the PATH whose `sh` body is `lines`; the PATH holds no other command, so it has builtins only. */
  script: (name: string, lines: string[]) => void;
  /** The argument lists `name` was called with, in order. */
  callsOf: (name: string) => string[][];
  /** What `name` read from stdin, one entry per call whose last argument was `-`. */
  stdinOf: (name: string) => string[];
  gitConfig: (key: string) => string;
  setGitConfig: (key: string, value: string) => void;
  remove: () => void;
}

export function testLaptop(): TestLaptop {
  const folders = laptopFolders();
  const said: string[] = [];
  const asked: string[] = [];
  const commands = commandsOf(folders);

  commands.command("claude");

  return {
    context: contextOf(folders, said, asked),
    said,
    asked,
    bin: folders.bin,
    nodeBin: folders.nodeBin,
    ...commands,
    gitConfig: (key) => gitConfigOf(folders.home, key),
    setGitConfig: (key, value) => setGitConfigOf(folders.home, key, value),
    remove: () => rmSync(folders.root, { recursive: true, force: true }),
  };
}

type Commands = Pick<
  TestLaptop,
  "command" | "commandFailingOn" | "script" | "callsOf" | "stdinOf"
>;

function commandsOf(folders: LaptopFolders): Commands {
  const command = (name: string, status: number | string = 0) =>
    writeRecorder(join(folders.bin, name), join(folders.calls, name), status);

  return {
    command,
    commandFailingOn: (name, subcommand) =>
      command(name, `$([ "$2" = "${subcommand}" ] && echo 1 || echo 0)`),
    script: (name, lines) => {
      writeFileSync(
        join(folders.bin, name),
        ["#!/bin/sh", ...lines, ""].join("\n"),
      );
      chmodSync(join(folders.bin, name), 0o755);
    },
    callsOf: (name) => callsIn(join(folders.calls, name)),
    stdinOf: (name) => callsIn(join(folders.calls, `${name}.stdin`)).flat(),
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

  writeFiles(assets, files);
}

function realGit(): string {
  return execFileSync("which", ["git"], { encoding: "utf8" }).trim();
}

function writeRecorder(
  path: string,
  calls: string,
  status: number | string,
): void {
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      `printf '%s\\n' "$@" '${END_OF_CALL}' >> '${calls}'`,
      "for last; do :; done",
      `[ "$last" = "-" ] && { while IFS= read -r line || [ -n "$line" ]; do printf '%s\\n' "$line"; done; printf '%s\\n' '${END_OF_CALL}'; } >> '${calls}.stdin'`,
      `exit ${status}`,
      "",
    ].join("\n"),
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
