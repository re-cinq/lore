import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { bakedBuild } from "../work/versions/baked-build.js";
import { assetsBeside } from "../work/install/refresh.js";
import type { SetupContext } from "./setup.js";

/** The laptop `setup` was started on; `entryFolder` is the folder of the running entry file, one below the package root in the bundle and in a checkout alike. */
export function processSetupContext(entryFolder: string): SetupContext {
  return {
    home: homedir(),
    args: process.argv.slice(3),
    cwd: process.cwd(),
    env: process.env,
    nodePath: process.execPath,
    nodeVersion: process.versions.node,
    assets: assetsBeside(entryFolder),
    build: bakedBuild() ?? { version: "0.0.0-dev", commit: "unknown" },
    patienceMs: 120_000,
    ask: askOnTerminal,
    say: (line) => console.log(line),
  };
}

/** Empty when there is nobody to ask: under CI, or with the answer piped in. */
async function askOnTerminal(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return "";
  }
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const answer = await terminal.question(question);

  terminal.close();

  return answer;
}
