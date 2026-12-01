import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { parse } from "yaml";

// The action-pinning rule of docs/security/supply-chain-hardening.md: an action
// from outside GitHub's own `actions/` and `github/` owners runs by full commit
// SHA, because a tag can be moved under us. The entries below were pinned by tag
// before the rule was written, with how often each occurs; each one is to be
// pinned and its count lowered. Nothing may be added and no count raised.
const PINNED_BY_TAG_BEFORE_THE_RULE = {
  "_build-image.yml docker/build-push-action@v7": 3,
  "_build-image.yml docker/login-action@v4": 2,
  "_build-image.yml docker/metadata-action@v5": 1,
  "_build-image.yml docker/setup-buildx-action@v3": 2,
  "helm-render.yml azure/setup-helm@v4": 1,
  "pr-checks.yml stefanzweifel/git-auto-commit-action@v5": 1,
};

const WORKFLOWS_DIR = ".github/workflows";
const FIRST_PARTY_OWNERS = ["actions/", "github/"];

function usesOf(workflow) {
  return Object.values(workflow.jobs ?? {}).flatMap((job) => [
    ...(job.uses ? [job.uses] : []),
    ...(job.steps ?? []).map((step) => step.uses).filter(Boolean),
  ]);
}

function thirdPartyUses() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((file) => /\.ya?ml$/.test(file))
    .flatMap((file) => {
      const workflow = parse(readFileSync(`${WORKFLOWS_DIR}/${file}`, "utf8"));

      return usesOf(workflow)
        .filter((uses) => !uses.startsWith("./"))
        .filter(
          (uses) => !FIRST_PARTY_OWNERS.some((owner) => uses.startsWith(owner)),
        )
        .map((uses) => ({ file, uses }));
    });
}

function unpinnedCounts() {
  const counts = {};

  for (const { file, uses } of thirdPartyUses()) {
    if (!/@[0-9a-f]{40}$/.test(uses)) {
      counts[`${file} ${uses}`] = (counts[`${file} ${uses}`] ?? 0) + 1;
    }
  }

  return counts;
}

test("every third-party action runs by full commit SHA, apart from the tags pinned before the rule", () => {
  const counts = unpinnedCounts();

  assert.deepEqual(
    Object.keys(counts).filter(
      (entry) => counts[entry] > (PINNED_BY_TAG_BEFORE_THE_RULE[entry] ?? 0),
    ),
    [],
  );
});

test("the list of actions pinned by tag counts only uses that are still unpinned", () => {
  const counts = unpinnedCounts();

  assert.deepEqual(
    Object.keys(PINNED_BY_TAG_BEFORE_THE_RULE).filter(
      (entry) => PINNED_BY_TAG_BEFORE_THE_RULE[entry] > (counts[entry] ?? 0),
    ),
    [],
  );
});
