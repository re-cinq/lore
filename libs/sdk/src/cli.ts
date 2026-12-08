// The `lore-sdk` command (specs/lore-sdk FR-022, FR-025): `lore-sdk fake` starts a fake Lore and prints where it answers and its token, in the shape floor studio prints its `FLOOR_*` lines.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { DEFAULT_SCOPES, SCOPES, type Scope } from "./fake/fake-lore.js";
import { startFakeLore, type RunningFakeLore } from "./fake/fake-server.js";
import { parseSeed } from "./fake/seed.js";
import { enforceTrue } from "./lore-error.js";

export interface Shell {
  out: (line: string) => void;
  err: (line: string) => void;
}

const USAGE =
  "usage: lore-sdk fake [--seed <file>] [--port <n>] [--scope <scope>]...";

const fail = (message: string) => new Error(message);

export interface CliResult {
  /** The fake Lore the command started, null when it started nothing. */
  lore: RunningFakeLore | null;
  /** What the process exits with: 0 while a fake Lore runs, 1 when nothing started. */
  exitCode: 0 | 1;
}

/** Starts what `argv` asks for; writes why to `shell.err` when it cannot. */
export async function runCli(argv: string[], shell: Shell): Promise<CliResult> {
  try {
    const lore = await startFakeLore(optionsOf(argv));

    [
      `lore-sdk: fake Lore at ${lore.url}`,
      `  export LORE_API_URL=${lore.url}`,
      `  export LORE_TOKEN=${lore.token}`,
    ].forEach(shell.out);

    return { lore, exitCode: 0 };
  } catch (error) {
    shell.err(`lore-sdk: ${(error as Error).message}`);

    return { lore: null, exitCode: 1 };
  }
}

function optionsOf(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      seed: { type: "string" },
      port: { type: "string" },
      scope: { type: "string", multiple: true },
    },
  });

  enforceTrue(positionals.join(" ") === "fake", fail, USAGE);

  const json = values.seed === undefined ? {} : jsonIn(values.seed);
  const port = portOf(values.port);
  const scopes = scopesOf(values.scope);

  return { seed: parseSeed(json), port, scopes };
}

function jsonIn(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch (error) {
    throw fail(`cannot read the seed ${file}: ${(error as Error).message}`);
  }
}

const HIGHEST_PORT = 65_535;

function portOf(port = "0"): number {
  enforceTrue(
    /^\d+$/.test(port) && Number(port) <= HIGHEST_PORT,
    fail,
    `--port ${port} is not a port`,
  );

  return Number(port);
}

function scopesOf(named: string[] = [...DEFAULT_SCOPES]): Scope[] {
  const unknown = named.find((scope) => !SCOPES.includes(scope as Scope));

  enforceTrue(
    unknown === undefined,
    fail,
    `--scope ${unknown} is not one of ${SCOPES.join(", ")}`,
  );

  return named as Scope[];
}
