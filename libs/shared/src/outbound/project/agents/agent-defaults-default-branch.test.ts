import { describe, expect, it } from "vitest";
import { loadAgentDefaults } from "./agent-defaults-files.js";

const MAIN_AS_GIT_BASE = /origin\/main|origin main|\bmain\.\.\.?HEAD/;
const PLACEHOLDER = "<DEFAULT>";
const DEFAULT_AS_GIT_BASE = /origin[ /]<DEFAULT>|<DEFAULT>\.\./;
const OTHER_PLACEHOLDER = /<default branch>/i;
const READS_ORIGIN_HEAD =
  /symbolic-ref --short refs\/remotes\/origin\/HEAD \| sed 's#\^origin\/##'/;
const ASKS_THE_REMOTE =
  /remote show origin \| sed -n 's\/\.\*HEAD branch: \/\/p'/;

const REFUSES_UNSAFE_NAME =
  /A name with any character other than letters, digits, `\.`, `_`, `-` and `\/` goes into no command/;
const MAIN_AS_BASELINE =
  /\bmain(?:'s)? (?:already ha[ds]|never needs|deleted|last projected)|\b(?:on top of|onto|not on|keep) main\b/;

function definesBeforeUse(prompt: string): boolean {
  const firstUse = prompt.search(DEFAULT_AS_GIT_BASE);
  const local = prompt.search(READS_ORIGIN_HEAD);
  const remote = prompt.search(ASKS_THE_REMOTE);

  return local >= 0 && local < remote && remote < firstUse;
}

describe("the shipped agent prompts on a repository whose default branch is not main", () => {
  it("names main as a git base in no shipped prompt, so no command can be copied onto the wrong branch of a repository that has both develop and main", () => {
    expect(
      loadAgentDefaults()
        .filter((def) => MAIN_AS_GIT_BASE.test(def.prompt ?? ""))
        .map((def) => def.name),
    ).toEqual([]);
  });

  it("spells the default branch's placeholder one way, <DEFAULT>, in every shipped prompt", () => {
    expect(
      loadAgentDefaults()
        .filter((def) => OTHER_PLACEHOLDER.test(def.prompt ?? ""))
        .map((def) => def.name),
    ).toEqual([]);
  });

  it("tells every prompt that uses <DEFAULT> to put a name with a character a shell reads, such as $ or ;, into no command", () => {
    expect(
      loadAgentDefaults()
        .filter((def) => (def.prompt ?? "").includes(PLACEHOLDER))
        .filter((def) => !REFUSES_UNSAFE_NAME.test(def.prompt ?? ""))
        .map((def) => def.name),
    ).toEqual([]);
  });

  it("calls the branch a ticket is rebased onto and compared with the default branch, never main, in the prompts that use <DEFAULT>", () => {
    expect(
      loadAgentDefaults()
        .filter((def) => (def.prompt ?? "").includes(PLACEHOLDER))
        .filter((def) => MAIN_AS_BASELINE.test(def.prompt ?? ""))
        .map((def) => def.name),
    ).toEqual([]);
  });

  it("has every prompt that fetches, merges, rebases onto or diffs against <DEFAULT> first find the default branch from origin/HEAD, then from the remote", () => {
    const using = loadAgentDefaults().filter((def) =>
      (def.prompt ?? "").includes(PLACEHOLDER),
    );

    expect({
      using: using.map((def) => def.name).sort(),
      undefinedBeforeUse: using
        .filter((def) => !definesBeforeUse(def.prompt ?? ""))
        .map((def) => def.name),
    }).toEqual({
      using: [
        "code-review",
        "code-review-recheck",
        "gap-fill",
        "loop-dod",
        "loop-fix-ci",
        "loop-sync",
        "loop-tdd-round",
        "loop-test-review",
        "onboard-fix-ci",
        "spec-draft",
        "spec-rework",
      ],
      undefinedBeforeUse: [],
    });
  });
});
