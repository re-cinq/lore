#!/usr/bin/env node
import { runCli } from "./cli.js";

const { exitCode } = await runCli(process.argv.slice(2), {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
});

process.exitCode = exitCode;
