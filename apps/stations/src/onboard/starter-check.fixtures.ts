import type { StarterCheck } from "./starter-check.js";

/** A starter check that passes for a person with GitHub id 1004 on repository 9001, which GitHub names as the run does. */
export const STARTER_PASSES: { check: StarterCheck } = {
  check: (run) =>
    Promise.resolve({
      ok: true,
      startedBy: "person:1004",
      githubRepoId: 9001,
      githubRepo: run.repo,
    }),
};

/** The same repository after a rename: the run still names it acme/app, and GitHub answers acme/renamed-app for its id. */
export const RENAMED_ON_GITHUB: StarterCheck = () =>
  Promise.resolve({
    ok: true,
    startedBy: "person:1004",
    githubRepoId: 9001,
    githubRepo: "acme/renamed-app",
  });
