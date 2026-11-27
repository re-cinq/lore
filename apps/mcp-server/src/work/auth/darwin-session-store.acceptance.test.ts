import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSessionStore, type CommandRunner } from "./session-store.js";

const BACKSLASH = String.fromCharCode(92);
const NEWLINE = String.fromCharCode(10);
const CARRIAGE_RETURN = String.fromCharCode(13);
const TAB = String.fromCharCode(9);

const PLAIN_API = "https://lore.example";
const PLAIN_TOKEN = "tok_darwin_secret";
const SPECIAL_API = `https://lore.example/org one/"two"${BACKSLASH}three`;
const SPECIAL_TOKEN = `tok_"a b"${BACKSLASH}c`;
const SERVICE = "lore-session";

interface RecordedCall {
  cmd: string;
  args: string[];
  input: string | undefined;
}

interface StoreFlags {
  service: string;
  account: string;
  password: string;
}

interface LookupFlags {
  service: string;
  account: string;
  wantsPassword: boolean;
}

type KeychainEntries = Map<string, Map<string, string>>;

const tempDirs: string[] = [];

describe("darwin session storage", () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();

      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("stores a session on darwin via /usr/bin/security without the token in argv, passing it on stdin with service lore-session and account apiUrl, and round-trips spaces, double quotes, and backslashes", async () => {
    const dir = createTempHome();
    const { calls, entries, run } = darwinKeychainRunner();
    const store = createSessionStore({ platform: "darwin", home: dir, run });

    await store.set(PLAIN_API, PLAIN_TOKEN);
    const readPlain = await store.get(PLAIN_API);

    await store.set(SPECIAL_API, SPECIAL_TOKEN);
    const readSpecial = await store.get(SPECIAL_API);

    expect({
      setCmd: calls[0]?.cmd,
      plainTokenInArgs: callHasTokenInArgs(calls[0], PLAIN_TOKEN),
      plainStdinHasToken: callHasTokenInStdin(calls[0], PLAIN_TOKEN),
      specialTokenInArgs: callHasTokenInArgs(calls[2], SPECIAL_TOKEN),
      plainEntry: readKeychainEntry(entries, SERVICE, PLAIN_API),
      specialEntry: readKeychainEntry(entries, SERVICE, SPECIAL_API),
      readPlain,
      readSpecial,
      sessionFileExists: existsSync(join(dir, ".lore", "session.json")),
    }).toEqual({
      setCmd: "/usr/bin/security",
      plainTokenInArgs: false,
      plainStdinHasToken: true,
      specialTokenInArgs: false,
      plainEntry: PLAIN_TOKEN,
      specialEntry: SPECIAL_TOKEN,
      readPlain: PLAIN_TOKEN,
      readSpecial: SPECIAL_TOKEN,
      sessionFileExists: false,
    });
  });

  it("refuses a token containing a newline on darwin without spawning anything or writing session.json", async () => {
    const dir = createTempHome();
    const { calls, run } = darwinKeychainRunner();
    const store = createSessionStore({ platform: "darwin", home: dir, run });

    await expect(
      store.set(PLAIN_API, `tok_line1${NEWLINE}tok_line2`),
    ).rejects.toThrow(/./);

    expect({
      calls,
      sessionFileExists: existsSync(join(dir, ".lore", "session.json")),
    }).toEqual({
      calls: [],
      sessionFileExists: false,
    });
  });

  it("refuses a token containing a carriage return on darwin without spawning anything or writing session.json", async () => {
    const dir = createTempHome();
    const { calls, run } = darwinKeychainRunner();
    const store = createSessionStore({ platform: "darwin", home: dir, run });

    await expect(
      store.set(PLAIN_API, `tok_line1${CARRIAGE_RETURN}tok_line2`),
    ).rejects.toThrow(/./);

    expect({
      calls,
      sessionFileExists: existsSync(join(dir, ".lore", "session.json")),
    }).toEqual({
      calls: [],
      sessionFileExists: false,
    });
  });

  it("never writes more than one command line to security -i when the API URL contains a line break", async () => {
    const dir = createTempHome();
    const { calls, run } = darwinKeychainRunner();
    const store = createSessionStore({ platform: "darwin", home: dir, run });
    const injectedApi = `${PLAIN_API}${NEWLINE}delete-generic-password -s ${SERVICE} -a other${CARRIAGE_RETURN}x`;

    await store.set(injectedApi, PLAIN_TOKEN).catch(() => undefined);

    const stdinLineBreaks = calls
      .filter((call) => typeof call.input === "string")
      .map((call) => (call.input ?? "").replace(/\n$/, ""))
      .filter((body) => /[\r\n]/.test(body));

    expect(stdinLineBreaks).toEqual([]);
  });

  it("refuses an API URL containing a line break on darwin without spawning anything or writing session.json", async () => {
    const dir = createTempHome();
    const { calls, run } = darwinKeychainRunner();
    const store = createSessionStore({ platform: "darwin", home: dir, run });

    await expect(
      store.set(`${PLAIN_API}${NEWLINE}evil`, PLAIN_TOKEN),
    ).rejects.toThrow(/./);
    await expect(
      store.set(`${PLAIN_API}${CARRIAGE_RETURN}evil`, PLAIN_TOKEN),
    ).rejects.toThrow(/./);

    expect({
      calls,
      sessionFileExists: existsSync(join(dir, ".lore", "session.json")),
    }).toEqual({
      calls: [],
      sessionFileExists: false,
    });
  });

  it("falls back to mode 0600 session.json on darwin when /usr/bin/security exits non-zero without passing the token in argv", async () => {
    const dir = createTempHome();
    const { calls, run } = failingRunner();
    const store = createSessionStore({ platform: "darwin", home: dir, run });

    await store.set(PLAIN_API, PLAIN_TOKEN);
    const file = join(dir, ".lore", "session.json");
    const readBack = await store.get(PLAIN_API);

    expect({
      spawnedCmd: calls[0]?.cmd,
      tokenInArgs: calls[0]?.args.some((arg) => arg.includes(PLAIN_TOKEN)),
      stdinHasToken:
        typeof calls[0]?.input === "string" &&
        calls[0].input.includes(PLAIN_TOKEN),
      fileMode: statSync(file).mode & 0o777,
      dirMode: statSync(join(dir, ".lore")).mode & 0o777,
      content: JSON.parse(readFileSync(file, "utf8")) as unknown,
      readBack,
    }).toEqual({
      spawnedCmd: "/usr/bin/security",
      tokenInArgs: false,
      stdinHasToken: true,
      fileMode: 0o600,
      dirMode: 0o700,
      content: { sessions: { [PLAIN_API]: { token: PLAIN_TOKEN } } },
      readBack: PLAIN_TOKEN,
    });
  });
});

function createTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "lore-darwin-session-"));

  tempDirs.push(dir);

  return dir;
}

function callHasTokenInArgs(
  call: RecordedCall | undefined,
  token: string,
): boolean {
  return call ? call.args.some((arg) => arg.includes(token)) : false;
}

function callHasTokenInStdin(
  call: RecordedCall | undefined,
  token: string,
): boolean {
  return typeof call?.input === "string" && call.input.includes(token);
}

function readKeychainEntry(
  entries: KeychainEntries,
  service: string,
  account: string,
): string | undefined {
  return entries.get(service)?.get(account);
}

function failingRunner() {
  const calls: RecordedCall[] = [];
  const run: CommandRunner = async (cmd, args, input) => {
    calls.push({ cmd, args, input });

    return { code: 1, stdout: "" };
  };

  return { calls, run };
}

function darwinKeychainRunner() {
  const calls: RecordedCall[] = [];
  const entries: KeychainEntries = new Map();
  const run: CommandRunner = async (cmd, args, input) => {
    calls.push({ cmd, args, input });

    return executeSecurityCommand(entries, cmd, args, input ?? "");
  };

  return { calls, entries, run };
}

function executeSecurityCommand(
  entries: KeychainEntries,
  cmd: string,
  args: string[],
  input: string,
): { code: number; stdout: string } {
  if (cmd !== "/usr/bin/security") {
    return { code: 1, stdout: "" };
  }

  if (args[0] === "find-generic-password") {
    return runFindPassword(entries, args.slice(1));
  }

  if (args[0] === "delete-generic-password") {
    return runDeletePassword(entries, args.slice(1));
  }

  if (isInteractiveSecurityArgs(args)) {
    return runInteractiveStore(entries, input);
  }

  return { code: 1, stdout: "" };
}

function isInteractiveSecurityArgs(args: string[]): boolean {
  return args.includes("-i") && !args.includes("add-generic-password");
}

function runFindPassword(
  entries: KeychainEntries,
  args: string[],
): { code: number; stdout: string } {
  const flags = parseLookupFlags(args);

  if (!flags || !flags.wantsPassword) {
    return { code: 1, stdout: "" };
  }

  const stored = entries.get(flags.service)?.get(flags.account);

  return stored === undefined
    ? { code: 44, stdout: "" }
    : { code: 0, stdout: `${stored}${NEWLINE}` };
}

function runDeletePassword(
  entries: KeychainEntries,
  args: string[],
): { code: number; stdout: string } {
  const flags = parseLookupFlags(args);

  if (!flags) {
    return { code: 1, stdout: "" };
  }

  entries.get(flags.service)?.delete(flags.account);

  return { code: 0, stdout: "" };
}

function runInteractiveStore(
  entries: KeychainEntries,
  input: string,
): { code: number; stdout: string } {
  const lines = input.split(NEWLINE);
  let storedCount = 0;

  for (const line of lines) {
    const outcome = applyInteractiveLine(entries, line);

    if (outcome === "error") {
      return { code: 1, stdout: "" };
    }

    if (outcome === "stored") {
      storedCount += 1;
    }
  }

  return storedCount > 0 ? { code: 0, stdout: "" } : { code: 1, stdout: "" };
}

const IGNORED_INTERACTIVE_COMMANDS = new Set(["", "quit", "exit"]);

function applyInteractiveLine(
  entries: KeychainEntries,
  rawLine: string,
): "skip" | "stored" | "error" {
  const trimmed = normalizeInteractiveLine(rawLine);

  if (IGNORED_INTERACTIVE_COMMANDS.has(trimmed)) {
    return "skip";
  }

  const parsed = parseInteractiveStoreLine(trimmed);

  if (!parsed) {
    return "error";
  }

  storeKeychainPassword(entries, parsed);

  return "stored";
}

function normalizeInteractiveLine(rawLine: string): string {
  const withoutCr = rawLine.endsWith(CARRIAGE_RETURN)
    ? rawLine.slice(0, -1)
    : rawLine;

  return withoutCr.trim();
}

function parseInteractiveStoreLine(line: string): StoreFlags | null {
  const tokens = splitSecurityArgs(line);

  return tokens ? parseAddGenericPassword(tokens) : null;
}

function storeKeychainPassword(
  entries: KeychainEntries,
  parsed: StoreFlags,
): void {
  const serviceEntries =
    entries.get(parsed.service) ?? new Map<string, string>();

  serviceEntries.set(parsed.account, parsed.password);
  entries.set(parsed.service, serviceEntries);
}

function parseAddGenericPassword(tokens: string[]): StoreFlags | null {
  if (tokens[0] !== "add-generic-password") {
    return null;
  }

  return parseStoreFlags(tokens.slice(1));
}

function parseStoreFlags(args: string[]): StoreFlags | null {
  const values = readFlagValues(
    args,
    new Set(["-U"]),
    new Set(["-s", "-a", "-w"]),
  );

  if (!values) {
    return null;
  }

  const target = readKeychainTarget(values);
  const password = values.get("-w");

  return target && password !== undefined ? { ...target, password } : null;
}

function parseLookupFlags(args: string[]): LookupFlags | null {
  const values = readFlagValues(args, new Set(["-w"]), new Set(["-s", "-a"]));

  if (!values) {
    return null;
  }

  const target = readKeychainTarget(values);

  return target ? { ...target, wantsPassword: values.has("-w") } : null;
}

function readKeychainTarget(
  values: Map<string, string>,
): { service: string; account: string } | null {
  const service = values.get("-s");
  const account = values.get("-a");

  if (!service || !account) {
    return null;
  }

  return { service, account };
}

function readFlagValues(
  args: string[],
  boolFlags: Set<string>,
  valueFlags: Set<string>,
): Map<string, string> | null {
  const values = new Map<string, string>();
  let index = 0;

  while (index < args.length) {
    const flag = args[index];

    if (boolFlags.has(flag)) {
      values.set(flag, "true");
      index += 1;
      continue;
    }

    if (!valueFlags.has(flag) || index + 1 >= args.length) {
      return null;
    }

    values.set(flag, args[index + 1]);
    index += 2;
  }

  return values;
}

function splitSecurityArgs(line: string): string[] | null {
  const tokens: string[] = [];
  let index = skipSpaces(line, 0);

  while (index < line.length) {
    const parsed = readSecurityToken(line, index);

    if (!parsed) {
      return null;
    }

    tokens.push(parsed.value);
    index = skipSpaces(line, parsed.nextIndex);
  }

  return tokens;
}

function readSecurityToken(
  line: string,
  start: number,
): { value: string; nextIndex: number } | null {
  let index = start;
  let value = "";

  while (index < line.length && !isSpace(line[index])) {
    const segment = readTokenSegment(line, index);

    if (!segment) {
      return null;
    }

    value += segment.text;
    index = segment.nextIndex;
  }

  return { value, nextIndex: index };
}

function readTokenSegment(
  line: string,
  index: number,
): { text: string; nextIndex: number } | null {
  const ch = line[index];

  if (ch === '"') {
    return readDoubleQuoted(line, index + 1);
  }

  if (ch === "'") {
    return readSingleQuoted(line, index + 1);
  }

  if (ch !== BACKSLASH) {
    return { text: ch, nextIndex: index + 1 };
  }

  return index + 1 < line.length
    ? { text: line[index + 1], nextIndex: index + 2 }
    : null;
}

function readDoubleQuoted(
  line: string,
  start: number,
): { text: string; nextIndex: number } | null {
  let index = start;
  let text = "";

  while (index < line.length) {
    const step = readDoubleQuotedStep(line, index);

    if (!step) {
      return null;
    }

    if (step.done) {
      return { text, nextIndex: step.nextIndex };
    }

    text += step.char;
    index = step.nextIndex;
  }

  return null;
}

function readDoubleQuotedStep(
  line: string,
  index: number,
):
  | { done: true; nextIndex: number }
  | { done: false; char: string; nextIndex: number }
  | null {
  const ch = line[index];

  if (ch === '"') {
    return { done: true, nextIndex: index + 1 };
  }

  if (ch !== BACKSLASH) {
    return { done: false, char: ch, nextIndex: index + 1 };
  }

  if (index + 1 >= line.length) {
    return null;
  }

  return { done: false, char: line[index + 1], nextIndex: index + 2 };
}

function readSingleQuoted(
  line: string,
  start: number,
): { text: string; nextIndex: number } | null {
  let index = start;
  let text = "";

  while (index < line.length) {
    const ch = line[index];

    if (ch === "'") {
      return { text, nextIndex: index + 1 };
    }

    text += ch;
    index += 1;
  }

  return null;
}

function skipSpaces(line: string, start: number): number {
  let index = start;

  while (index < line.length && isSpace(line[index])) {
    index += 1;
  }

  return index;
}

function isSpace(ch: string): boolean {
  return ch === " " || ch === TAB;
}
