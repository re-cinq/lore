import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const PACKAGE_ROOT = resolve(import.meta.dirname, "..");

const LOCK = join(tmpdir(), "lore-mcp-pack.lock");
const OWNER = join(LOCK, "pid");
const RETRY_MS = 200;

// prepack empties and refills assets/, so two test files packing at once break each other.
export function whilePacking<Result>(run: () => Result): Result {
  while (!locked()) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
  }

  try {
    return run();
  } finally {
    rmSync(LOCK, { recursive: true, force: true });
  }
}

export function npmPack(flags: string[]): SpawnSyncReturns<string> {
  return whilePacking(() =>
    spawnSync("npm", ["pack", ...flags], {
      cwd: PACKAGE_ROOT,
      encoding: "utf8",
    }),
  );
}

function locked(): boolean {
  try {
    mkdirSync(LOCK);
  } catch {
    releaseWhenOwnerIsGone();

    return false;
  }
  writeFileSync(OWNER, String(process.pid));

  return true;
}

function releaseWhenOwnerIsGone(): void {
  const owner = Number(readOwner());

  if (owner > 0 && !isRunning(owner)) {
    rmSync(LOCK, { recursive: true, force: true });
  }
}

function readOwner(): string {
  try {
    return readFileSync(OWNER, "utf8");
  } catch {
    return "";
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}
