import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSessionStore, type CommandRunner } from "./session-store.js";

const API = "https://lore.example";

const home = () => mkdtempSync(join(tmpdir(), "lore-session-"));

describe("createSessionStore", () => {
  it("stores the session in secret-tool on linux, passing the secret on stdin and not in the arguments", async () => {
    const { calls, run } = recorder([{ code: 0 }]);
    const store = createSessionStore({ platform: "linux", home: home(), run });

    await store.set(API, "tok_secret");

    expect(calls).toEqual([
      {
        cmd: "secret-tool",
        args: [
          "store",
          "--label",
          "Lore session",
          "service",
          "lore-session",
          "account",
          API,
        ],
        input: "tok_secret",
      },
    ]);
  });

  it("stores the session on darwin by writing a quoted add-generic-password line to security -i on stdin", async () => {
    const { calls, run } = recorder([{ code: 0 }]);
    const store = createSessionStore({ platform: "darwin", home: home(), run });

    await store.set(API, 'tok "a" b\\c');

    expect(calls).toEqual([
      {
        cmd: "/usr/bin/security",
        args: ["-i"],
        input:
          'add-generic-password -U -s "lore-session" -a "https://lore.example" -w "tok \\"a\\" b\\\\c"\n',
      },
    ]);
  });

  it("falls back to a 0600 session.json in a 0700 directory when the credential store fails, and refuses a symlinked file", async () => {
    const dir = home();
    const { run } = recorder([{ code: 1 }, { code: 1 }]);
    const store = createSessionStore({ platform: "linux", home: dir, run });

    await store.set(API, "tok_file");

    const file = join(dir, ".lore", "session.json");

    expect({
      fileMode: statSync(file).mode & 0o777,
      dirMode: statSync(join(dir, ".lore")).mode & 0o777,
      content: JSON.parse(readFileSync(file, "utf8")) as unknown,
      readBack: await store.get(API),
    }).toEqual({
      fileMode: 0o600,
      dirMode: 0o700,
      content: { sessions: { [API]: { token: "tok_file" } } },
      readBack: "tok_file",
    });

    const other = home();

    mkdirSync(join(other, ".lore"));
    writeFileSync(join(other, "real.json"), "{}");
    symlinkSync(join(other, "real.json"), join(other, ".lore", "session.json"));
    const refused = createSessionStore({
      platform: "linux",
      home: other,
      run: recorder([{ code: 1 }, { code: 1 }]).run,
    });

    await expect(refused.set(API, "x")).rejects.toThrow(/symlink/);
  });
});

function recorder(results: Array<{ code: number; stdout?: string }>) {
  const calls: Array<{ cmd: string; args: string[]; input?: string }> = [];
  const run: CommandRunner = async (cmd, args, input) => {
    calls.push({ cmd, args, input });
    const next = results.shift() ?? { code: 1 };

    return { code: next.code, stdout: next.stdout ?? "" };
  };

  return { calls, run };
}
