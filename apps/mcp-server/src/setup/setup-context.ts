import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import type { BakedBuild } from "../work/versions/baked-build.js";

/** Everything `setup` reads from the machine, so a test can hand it a laptop of its own. */
export interface SetupContext {
  home: string;
  /** What followed `setup` on the command line. */
  args: string[];
  /** The folder setup was started in. */
  cwd: string;
  env: NodeJS.ProcessEnv;
  nodePath: string;
  nodeVersion: string;
  assets: string;
  build: BakedBuild;
  /** How long one command setup starts may take before it is stopped. */
  patienceMs: number;
  ask: (question: string) => Promise<string>;
  say: (line: string) => void;
}

export interface Ran {
  ok: boolean;
  stdout: string;
  /** Why it failed: what stopped it, else what it wrote to stderr, else its exit status. */
  cause: string;
}

/** Runs one command in the folder setup was started in, with the laptop's home, stopped after the patience; `input` is its stdin. */
export function run(
  context: SetupContext,
  command: string,
  args: string[],
  input = "",
): Ran {
  const ran = spawnSync(command, args, {
    cwd: context.cwd,
    env: { ...context.env, HOME: context.home },
    encoding: "utf8",
    timeout: context.patienceMs,
    input,
  });

  return {
    ok: ran.status === 0,
    stdout: ran.stdout,
    cause: causeOf(ran),
  };
}

/** A command that exited answered for itself; an error beside its exit status (a pipe it closed without reading its input) says less than it did. */
function causeOf(ran: SpawnSyncReturns<string>): string {
  if (ran.status === null) {
    return ran.error?.message ?? `stopped by ${String(ran.signal)}`;
  }

  return ran.stderr.trim() || `exit ${String(ran.status)}`;
}
