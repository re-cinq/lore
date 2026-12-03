import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { isBranchName } from "./line-start-branch.js";

const NAMES = [
  "main",
  "feature/One",
  "feature@v2",
  "release-1.2_rc",
  "x/HEAD",
  "HEAD/x",
  "b".repeat(255),
  "",
  " main",
  "ma in",
  "main\n",
  "ma\tin",
  "ma\u0007in",
  "ma\u007fin",
  "-main",
  "a..b",
  "a~1",
  "a^",
  "a:b",
  "a?",
  "a*",
  "a[b",
  "a\\b",
  "feature/",
  "feature.lock",
  "main.lock/x",
  "/feature",
  "feature//one",
  "feature.",
  "feature/.one",
  "main@{1}",
  "HEAD",
  "head",
  "Head",
  "refs/heads/main",
  "refs/x",
  "@",
  "b".repeat(256),
];

const REFUSED_BEYOND_GIT = new Set([
  "head",
  "Head",
  "refs/heads/main",
  "refs/x",
  "@",
  "b".repeat(256),
]);

function gitTakes(name: string): boolean {
  try {
    execFileSync("git", ["check-ref-format", "--branch", name], {
      cwd: tmpdir(),
      stdio: "ignore",
    });

    return true;
  } catch {
    return false;
  }
}

function hasGit(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });

    return true;
  } catch {
    return false;
  }
}

describe("isBranchName", () => {
  it("refuses HEAD in any letter case and a branch starting with refs/, which git would read as another ref", () => {
    expect(
      ["HEAD", "head", "refs/heads/main", "refs/x"].map(isBranchName),
    ).toEqual([false, false, false, false]);
  });

  it.skipIf(!hasGit())(
    "takes exactly the names git check-ref-format --branch takes, refusing more only for the names listed beside it",
    () => {
      const verdicts = NAMES.map((name) => ({
        name,
        lore: isBranchName(name),
        git: REFUSED_BEYOND_GIT.has(name) ? false : gitTakes(name),
      }));

      expect(verdicts.filter(({ lore, git }) => lore !== git)).toEqual([]);
    },
  );

  it("refuses every name listed as refused beyond git", () => {
    expect([...REFUSED_BEYOND_GIT].filter(isBranchName)).toEqual([]);
  });
});
