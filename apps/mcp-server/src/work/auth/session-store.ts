// Where the local MCP server keeps its session: the OS credential store, else a 0600 file.
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { execFile } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type CommandRunner = (
  cmd: string,
  args: string[],
  input?: string,
) => Promise<{ code: number; stdout: string }>;

export interface SessionStore {
  get(apiUrl: string): Promise<string | null>;
  set(apiUrl: string, token: string): Promise<void>;
  clear(apiUrl: string): Promise<void>;
}

export interface SessionStoreOptions {
  platform?: NodeJS.Platform;
  home?: string;
  run?: CommandRunner;
}

const SERVICE = "lore-session";
const SYMLINK_ERROR = "session file is a symlink";

interface SessionEntry {
  token: string;
}

interface SessionFile {
  sessions: Record<string, SessionEntry | undefined>;
}

interface StoreConfig {
  platform: NodeJS.Platform;
  run: CommandRunner;
  dirPath: string;
  filePath: string;
}

interface OsCommand {
  cmd: string;
  args: string[];
  stdin?: string;
}

export function createSessionStore(
  opts: SessionStoreOptions = {},
): SessionStore {
  const home = opts.home ?? homedir();
  const dirPath = join(home, ".lore");
  const config: StoreConfig = {
    platform: opts.platform ?? process.platform,
    run: opts.run ?? defaultRunner,
    dirPath,
    filePath: join(dirPath, "session.json"),
  };

  return {
    get: (apiUrl) => getStoredSession(config, apiUrl),
    set: (apiUrl, token) => setStoredSession(config, apiUrl, token),
    clear: (apiUrl) => clearStoredSession(config, apiUrl),
  };
}

async function getStoredSession(
  config: StoreConfig,
  apiUrl: string,
): Promise<string | null> {
  const fromOs = await osLookup(config, apiUrl);

  if (fromOs) {
    return fromOs;
  }

  try {
    const sessionFile = readSessionFile(config.filePath);
    const entry = sessionFile.sessions[apiUrl];

    return entry ? entry.token : null;
  } catch {
    // A symlinked or unreadable session file holds no session.
    return null;
  }
}

async function setStoredSession(
  config: StoreConfig,
  apiUrl: string,
  token: string,
): Promise<void> {
  if (config.platform === "darwin") {
    enforceSingleLineDarwinInputs(apiUrl, token);
  }

  if (await osStore(config, apiUrl, token)) {
    return;
  }

  const sessionFile = readSessionFile(config.filePath);

  sessionFile.sessions[apiUrl] = { token };
  writeSessionFile(config, sessionFile);
}

const LINE_BREAK = /[\r\n]/;

function enforceSingleLineDarwinInputs(apiUrl: string, token: string): void {
  enforceTrue(
    !LINE_BREAK.test(token),
    Error,
    "Refusing to store a session token containing a newline",
  );
  enforceTrue(
    !LINE_BREAK.test(apiUrl),
    Error,
    "Refusing to store a session for an API URL containing a newline",
  );
}

async function clearStoredSession(
  config: StoreConfig,
  apiUrl: string,
): Promise<void> {
  await osClear(config, apiUrl);
  const sessionFile = readSessionFile(config.filePath);

  delete sessionFile.sessions[apiUrl];
  writeSessionFile(config, sessionFile);
}

const TRAILING_EOL = new RegExp(
  `${String.fromCharCode(13)}?${String.fromCharCode(10)}$`,
);

async function osLookup(
  config: StoreConfig,
  apiUrl: string,
): Promise<string | null> {
  const spec = buildLookupCommand(config.platform, apiUrl);

  if (!spec) {
    return null;
  }

  const outcome = await config.run(spec.cmd, spec.args);
  const token = outcome.stdout.replace(TRAILING_EOL, "");

  return outcome.code === 0 && token ? token : null;
}

function buildLookupCommand(
  platform: NodeJS.Platform,
  apiUrl: string,
): OsCommand | null {
  if (platform === "linux") {
    return {
      cmd: "secret-tool",
      args: ["lookup", "service", SERVICE, "account", apiUrl],
    };
  }

  if (platform === "darwin") {
    return {
      cmd: "/usr/bin/security",
      args: ["find-generic-password", "-s", SERVICE, "-a", apiUrl, "-w"],
    };
  }

  return null;
}

async function osStore(
  config: StoreConfig,
  apiUrl: string,
  token: string,
): Promise<boolean> {
  const spec = buildStoreCommand(config.platform, apiUrl, token);

  if (!spec) {
    return false;
  }

  const outcome = await config.run(spec.cmd, spec.args, spec.stdin);

  return outcome.code === 0;
}

function buildStoreCommand(
  platform: NodeJS.Platform,
  apiUrl: string,
  token: string,
): OsCommand | null {
  if (platform === "linux") {
    return linuxStoreCommand(apiUrl, token);
  }

  if (platform === "darwin") {
    return darwinStoreCommand(apiUrl, token);
  }

  return null;
}

function linuxStoreCommand(apiUrl: string, token: string): OsCommand {
  return {
    cmd: "secret-tool",
    args: [
      "store",
      "--label",
      "Lore session",
      "service",
      SERVICE,
      "account",
      apiUrl,
    ],
    stdin: token,
  };
}

// `security -i` reads stdin so the token never appears in `ps`-visible argv.
function darwinStoreCommand(apiUrl: string, token: string): OsCommand {
  const line = [
    "add-generic-password",
    "-U",
    "-s",
    quoteForSecurity(SERVICE),
    "-a",
    quoteForSecurity(apiUrl),
    "-w",
    quoteForSecurity(token),
  ].join(" ");

  return { cmd: "/usr/bin/security", args: ["-i"], stdin: `${line}\n` };
}

function quoteForSecurity(value: string): string {
  const backslash = String.fromCharCode(92);
  const escaped = value
    .split(backslash)
    .join(backslash + backslash)
    .split('"')
    .join(backslash + '"');

  return `"${escaped}"`;
}

async function osClear(config: StoreConfig, apiUrl: string): Promise<void> {
  const spec = buildClearCommand(config.platform, apiUrl);

  if (spec) {
    await config.run(spec.cmd, spec.args);
  }
}

function buildClearCommand(
  platform: NodeJS.Platform,
  apiUrl: string,
): OsCommand | null {
  if (platform === "linux") {
    return {
      cmd: "secret-tool",
      args: ["clear", "service", SERVICE, "account", apiUrl],
    };
  }

  if (platform === "darwin") {
    return {
      cmd: "/usr/bin/security",
      args: ["delete-generic-password", "-s", SERVICE, "-a", apiUrl],
    };
  }

  return null;
}

function readSessionFile(filePath: string): SessionFile {
  refuseSymlink(filePath);

  try {
    const parsed = JSON.parse(
      readFileSync(filePath, "utf8"),
    ) as Partial<SessionFile>;

    return { sessions: parsed.sessions ?? {} };
  } catch {
    return { sessions: {} };
  }
}

function writeSessionFile(config: StoreConfig, sessionFile: SessionFile): void {
  refuseSymlink(config.filePath);
  mkdirSync(config.dirPath, { recursive: true, mode: 0o700 });
  chmodSync(config.dirPath, 0o700);
  const stagedPath = `${config.filePath}.${process.pid}.tmp`;

  writeFileSync(stagedPath, JSON.stringify(sessionFile), { mode: 0o600 });
  chmodSync(stagedPath, 0o600);
  renameSync(stagedPath, config.filePath);
}

function refuseSymlink(filePath: string): void {
  let isLink: boolean;

  try {
    isLink = lstatSync(filePath).isSymbolicLink();
  } catch {
    return;
  }

  enforceTrue(!isLink, Error, SYMLINK_ERROR);
}

export const defaultRunner: CommandRunner = (cmd, args, input) =>
  new Promise((resolve) => {
    const child = execFile(cmd, args, { timeout: 10_000 }, (err, stdout) => {
      resolve({ code: exitCodeFromError(err), stdout: String(stdout) });
    });

    child.on("error", () => resolve({ code: 1, stdout: "" }));
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input ?? "");
  });

function exitCodeFromError(err: (Error & { code?: unknown }) | null): number {
  if (!err) {
    return 0;
  }

  return typeof err.code === "number" ? err.code : 1;
}
