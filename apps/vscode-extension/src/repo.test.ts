import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gitConfigGlobal, unsetGitConfigGlobal } from "./repo.js";

const ORIGINAL = process.env.GIT_CONFIG_GLOBAL;
let dir: string | undefined;

afterEach(() => {
  if (dir) {
    rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  }

  if (ORIGINAL === undefined) {
    delete process.env.GIT_CONFIG_GLOBAL;

    return;
  }
  process.env.GIT_CONFIG_GLOBAL = ORIGINAL;
});

describe("unsetGitConfigGlobal (FR-356)", () => {
  it("removes lore.ingest-token from global git config and tolerates it being absent", () => {
    dir = mkdtempSync(join(tmpdir(), "lore-vscode-repo-"));
    process.env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig");
    execFileSync("git", ["config", "--global", "lore.ingest-token", "tok"]);
    execFileSync("git", ["config", "--global", "lore.api-url", "http://x"]);

    unsetGitConfigGlobal("lore.ingest-token");
    unsetGitConfigGlobal("lore.ingest-token");

    expect({
      token: gitConfigGlobal("lore.ingest-token"),
      apiUrl: gitConfigGlobal("lore.api-url"),
    }).toEqual({ token: null, apiUrl: "http://x" });
  });
});
