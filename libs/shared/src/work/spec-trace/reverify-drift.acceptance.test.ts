import { describe, it, expect, afterEach } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { EOL, tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { reverifyDriftedTest } from "./reverify-drift.js";

describe.skipIf(process.platform === "win32")(
  "reverifyDriftedTest (T396)",
  () => {
    const dirs: string[] = [];

    afterEach(() => {
      for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("dispatches a single tests.run for the affected selector in a trusted sandbox and returns RunResult", async () => {
      const dir = createManifestSandbox(dirs);
      const runLog = join(dir, "runs.log");
      const listLog = join(dir, "list.log");
      const listScript = join(dir, "list.mjs");
      const runScript = join(dir, "run.mjs");

      writeLoggingScript(listScript, listLog, "LIST", []);
      writeLoggingScript(runScript, runLog, null, {
        passed: true,
        covered: [{ file: "src/auth.ts", startLine: 10, endLine: 20 }],
      });
      writeManifest(dir, {
        list: `node ${JSON.stringify(listScript)}`,
        run: `node ${JSON.stringify(runScript)} "{selector}"`,
        coverage_format: "json",
      });

      const result = await reverifyDriftedTest(
        dir,
        "src/auth.test.ts::checks token",
        { env: {} },
      );

      expect(result).toEqual({
        passed: true,
        covered: [{ file: "src/auth.ts", startLine: 10, endLine: 20 }],
      });
      expect(readFileSync(runLog, "utf8").trim().split(EOL)).toEqual([
        "src/auth.test.ts::checks token",
      ]);
      expect(existsSync(listLog)).toBe(false);
    });

    it("throws executionRefusal without invoking any project command when LORE_DB_HOST is set", async () => {
      const dir = createManifestSandbox(dirs);
      const runLog = join(dir, "runs.log");
      const runScript = join(dir, "run.mjs");

      writeLoggingScript(runScript, runLog, null, {
        passed: true,
        covered: [],
      });
      writeManifest(dir, {
        list: "printf '[]'",
        run: `node ${JSON.stringify(runScript)} "{selector}"`,
        coverage_format: "json",
      });

      await expect(
        reverifyDriftedTest(dir, "src/auth.test.ts::checks token", {
          env: { LORE_DB_HOST: "lore-db.internal" },
        }),
      ).rejects.toThrow(
        "Test commands run only in a trusted sandbox — run in CI or locally.",
      );
      expect(existsSync(runLog)).toBe(false);
    });
  },
);

function createManifestSandbox(dirs: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "reverify-drift-"));

  dirs.push(dir);
  mkdirSync(join(dir, ".lore"), { recursive: true });

  return dir;
}

function writeLoggingScript(
  scriptPath: string,
  logPath: string,
  fixedEntry: string | null,
  output: unknown,
): void {
  const entryExpr =
    fixedEntry === null ? "process.argv[2]" : JSON.stringify(fixedEntry);

  writeFileSync(
    scriptPath,
    [
      'import { appendFileSync } from "node:fs";',
      `appendFileSync(${JSON.stringify(logPath)}, ${entryExpr} + ${JSON.stringify(EOL)});`,
      `process.stdout.write(${JSON.stringify(JSON.stringify(output))});`,
    ].join(EOL),
  );
}

function writeManifest(dir: string, manifest: Record<string, string>): void {
  writeFileSync(join(dir, ".lore", "test-commands.yml"), stringify(manifest));
}
