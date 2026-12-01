import { describe, it, expect, afterEach, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { reverifyDriftedTest } from "./reverify-drift.js";

describe("reverifyDriftedTest", () => {
  it("refuses before reading the manifest when LORE_DB_HOST is set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reverify-unit-"));

    try {
      await expect(
        reverifyDriftedTest(dir, "a.test.ts::t", {
          env: { LORE_DB_HOST: "db" },
        }),
      ).rejects.toThrow("trusted sandbox");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform === "win32")(
  "reverifyDriftedTest refusals",
  () => {
    const dirs: string[] = [];

    afterEach(() => {
      for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it.each(["", "   "])(
      "refuses a blank selector %j without running the project command",
      async (selector) => {
        const dir = sandbox(dirs);
        const marker = join(dir, "ran");

        writeRunScript(
          dir,
          `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x"); process.stdout.write(JSON.stringify({ passed: true, covered: [] }));`,
        );

        await expect(
          reverifyDriftedTest(dir, selector, { env: {} }),
        ).rejects.toThrow();
        expect(existsSync(marker)).toBe(false);
      },
    );

    it("refuses when the checkout has no test-command manifest", async () => {
      const dir = mkdtempSync(join(tmpdir(), "reverify-unit-"));

      dirs.push(dir);

      await expect(
        reverifyDriftedTest(dir, "a.test.ts::t", { env: {} }),
      ).rejects.toThrow("No test-command manifest");
    });

    it("rejects rather than reporting a pass when the run command exits non-zero", async () => {
      const dir = sandbox(dirs);

      writeRunScript(
        dir,
        `process.stdout.write(JSON.stringify({ passed: true, covered: [] })); process.exit(1);`,
      );

      await expect(
        reverifyDriftedTest(dir, "a.test.ts::t", { env: {} }),
      ).rejects.toThrow();
    });

    it("rejects when the run command does not emit JSON", async () => {
      const dir = sandbox(dirs);

      writeRunScript(dir, `process.stdout.write("all good");`);

      await expect(
        reverifyDriftedTest(dir, "a.test.ts::t", { env: {} }),
      ).rejects.toThrow("tests.run command did not emit valid JSON");
    });

    it("does not report a pass when the run command answers a non-boolean passed", async () => {
      const dir = sandbox(dirs);

      writeRunScript(
        dir,
        `process.stdout.write(JSON.stringify({ passed: "true", covered: [] }));`,
      );

      const result = await reverifyDriftedTest(dir, "a.test.ts::t", {
        env: {},
      });

      expect(result.passed).toBe(false);
    });
  },
);

describe.skipIf(process.platform === "win32")(
  "reverifyDriftedTest hostile selector and hung upstream",
  () => {
    const dirs: string[] = [];

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();

      for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("refuses a selector carrying shell command substitution without executing it", async () => {
      const dir = sandbox(dirs);
      const injected = join(dir, "injected");

      writeRunScript(
        dir,
        `process.stdout.write(JSON.stringify({ passed: true, covered: [] }));`,
      );

      await expect(
        reverifyDriftedTest(
          dir,
          `a.test.ts::t$(node -e 'require("fs").writeFileSync(${JSON.stringify(injected)}, "x")')`,
          { env: {} },
        ),
      ).rejects.toThrow();
      expect(existsSync(injected)).toBe(false);
    });

    it("rejects rather than hanging or passing when the run command exceeds the timeout", async () => {
      vi.stubEnv("LORE_TRACE_TIMEOUT_MS", "500");
      vi.resetModules();
      const { reverifyDriftedTest: reverify } =
        await import("./reverify-drift.js");
      const dir = sandbox(dirs);

      writeRunScript(
        dir,
        `setTimeout(() => process.stdout.write(JSON.stringify({ passed: true, covered: [] })), 10000);`,
      );

      await expect(
        reverify(dir, "a.test.ts::t", { env: {} }),
      ).rejects.toThrow();
    }, 8000);
  },
);

function sandbox(dirs: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "reverify-unit-"));

  dirs.push(dir);
  mkdirSync(join(dir, ".lore"), { recursive: true });

  return dir;
}

function writeRunScript(dir: string, body: string): void {
  const script = join(dir, "run.cjs");

  writeFileSync(script, body);
  writeFileSync(
    join(dir, ".lore", "test-commands.yml"),
    stringify({ run: `node ${JSON.stringify(script)} "{selector}"` }),
  );
}

describe.skipIf(process.platform === "win32")(
  "reverifyDriftedTest trust boundary and selector breakout",
  () => {
    const dirs: string[] = [];

    afterEach(() => {
      vi.unstubAllEnvs();

      for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("refuses from process.env when the caller passes no env and LORE_DB_HOST is set", async () => {
      vi.stubEnv("LORE_DB_HOST", "lore-db.internal");
      const dir = sandbox(dirs);
      const marker = join(dir, "ran");

      writeRunScript(
        dir,
        `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x"); process.stdout.write(JSON.stringify({ passed: true, covered: [] }));`,
      );

      await expect(reverifyDriftedTest(dir, "a.test.ts::t")).rejects.toThrow(
        "trusted sandbox",
      );
      expect(existsSync(marker)).toBe(false);
    });

    it("refuses a selector that closes the manifest's quotes to run a second command", async () => {
      const dir = sandbox(dirs);
      const injected = join(dir, "injected");

      writeRunScript(
        dir,
        `process.stdout.write(JSON.stringify({ passed: true, covered: [] }));`,
      );

      await expect(
        reverifyDriftedTest(dir, `a.test.ts::t" ; touch ${injected} ; echo "`, {
          env: {},
        }),
      ).rejects.toThrow(
        "reverifyDriftedTest refuses a test selector containing shell metacharacters",
      );
      expect(existsSync(injected)).toBe(false);
    });

    it.each([
      ["backtick substitution", (f: string) => `a.test.ts::t\`touch ${f}\``],
      ["command separator", (f: string) => `a.test.ts::t;touch ${f}`],
      ["pipe", (f: string) => `a.test.ts::t|touch ${f}`],
      ["background operator", (f: string) => `a.test.ts::t&touch ${f}`],
      ["newline", (f: string) => `a.test.ts::t\ntouch ${f}`],
    ])(
      "refuses a selector carrying a %s against an unquoted placeholder",
      async (_label, build) => {
        const dir = sandbox(dirs);
        const injected = join(dir, "injected");
        const script = join(dir, "run.cjs");

        writeFileSync(
          script,
          `process.stdout.write(JSON.stringify({ passed: true, covered: [] }));`,
        );
        writeFileSync(
          join(dir, ".lore", "test-commands.yml"),
          stringify({ run: `node ${JSON.stringify(script)} {selector}` }),
        );

        await expect(
          reverifyDriftedTest(dir, build(injected), { env: {} }),
        ).rejects.toThrow(
          "reverifyDriftedTest refuses a test selector containing shell metacharacters",
        );
        expect(existsSync(injected)).toBe(false);
      },
    );

    const selectorMetacharacters: ReadonlyArray<
      readonly [string, (file: string) => string]
    > = [
      ["output redirection", (f) => `a.test.ts::t>${f}`],
      ["input redirection", (f) => `a.test.ts::t<${f}`],
      ["variable expansion", (f) => `a.test.ts::t$HOME/${f}`],
      ["double quote", (f) => `a.test.ts::t"${f}"`],
      ["single quote", (f) => `a.test.ts::t'${f}'`],
      ["backslash", (f) => `a.test.ts::t\\${f}`],
      ["opening parenthesis", (f) => `a.test.ts::t(${f}`],
      ["closing parenthesis", (f) => `a.test.ts::t)${f}`],
      ["opening brace", (f) => `a.test.ts::t{${f}`],
      ["closing brace", (f) => `a.test.ts::t}${f}`],
      ["carriage return", (f) => `a.test.ts::t\rtouch ${f}`],
      ["NUL byte", (f) => `a.test.ts::t\0${f}`],
    ];

    it.each(selectorMetacharacters)(
      "refuses a selector carrying a %s without running the project command",
      async (_label, build) => {
        const dir = sandbox(dirs);
        const marker = join(dir, "ran");

        writeRunScript(
          dir,
          `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x"); process.stdout.write(JSON.stringify({ passed: true, covered: [] }));`,
        );

        await expect(
          reverifyDriftedTest(dir, build(marker), { env: {} }),
        ).rejects.toThrow(
          "reverifyDriftedTest refuses a test selector containing shell metacharacters",
        );
        expect(existsSync(marker)).toBe(false);
      },
    );
  },
);
