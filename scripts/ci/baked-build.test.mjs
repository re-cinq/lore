import { test } from "node:test";
import assert from "node:assert/strict";
import { bakedBuild, definesOf } from "./baked-build.mjs";

test("bakes 0.0.0-dev and the checkout's HEAD for an unstamped manifest outside Actions", () => {
  assert.deepEqual(
    bakedBuild({
      manifestVersion: "0.0.0",
      githubSha: undefined,
      head: () => "abc1234",
    }),
    { version: "0.0.0-dev", commit: "abc1234" },
  );
});

test("bakes 2.5.0 and GITHUB_SHA for a manifest stamped 2.5.0 on Actions, whatever HEAD says", () => {
  assert.deepEqual(
    bakedBuild({
      manifestVersion: "2.5.0",
      githubSha: "feed123",
      head: () => "abc1234",
    }),
    { version: "2.5.0", commit: "feed123" },
  );
});

test("never asks for HEAD when GITHUB_SHA names the commit, so a build with no git works", () => {
  const noGit = () => {
    throw new Error("git: command not found");
  };

  assert.equal(
    bakedBuild({ manifestVersion: "2.5.0", githubSha: "feed123", head: noGit })
      .commit,
    "feed123",
  );
});

test("fails with git's own error when neither GITHUB_SHA nor git names a commit", () => {
  const noGit = () => {
    throw new Error("git: command not found");
  };

  assert.throws(
    () => bakedBuild({ manifestVersion: "2.5.0", githubSha: "", head: noGit }),
    /git: command not found/,
  );
});

test("takes HEAD when GITHUB_SHA is an empty string", () => {
  assert.equal(
    bakedBuild({
      manifestVersion: "2.5.0",
      githubSha: "",
      head: () => "abc1234",
    }).commit,
    "abc1234",
  );
});

test("keeps 0.0.1 and 10.0.0 as they are: only 0.0.0 itself is unstamped", () => {
  assert.deepEqual(
    ["0.0.1", "10.0.0"].map(
      (manifestVersion) =>
        bakedBuild({ manifestVersion, head: () => "abc1234" }).version,
    ),
    ["0.0.1", "10.0.0"],
  );
});

test("writes each define as a JSON string, so a quote in a value cannot end it", () => {
  assert.deepEqual(definesOf({ version: '2.5.0"', commit: "abc1234" }), {
    __LORE_VERSION__: '"2.5.0\\""',
    __LORE_COMMIT__: '"abc1234"',
  });
});
