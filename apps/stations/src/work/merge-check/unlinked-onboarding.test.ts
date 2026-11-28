import { describe, it, expect } from "vitest";
import { InMemorySettings } from "@re-cinq/lore-shared/project/settings/settings-memory.js";
import { Settings } from "@re-cinq/lore-shared/project/settings/settings.js";
import {
  sweepUnlinkedOnboardingRepos,
  type UnlinkedOnboardingDeps,
} from "./unlinked-onboarding.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";

describe("sweepUnlinkedOnboardingRepos", () => {
  it("marks re-cinq/app onboarded with the URL of its merged lore/onboard/1a2b3c4d pull request when no onboarding URL is stored", async () => {
    const repo = {
      id: "repo-1",
      full_name: "re-cinq/app",
      onboarded_at: "2026-11-20T10:00:00Z",
    };
    const typoPull: PullRef = {
      repo: "re-cinq/app",
      number: 5,
      title: "Fix typo",
      branch: "fix/typo",
      state: "merged",
      labels: [],
      url: "https://github.com/re-cinq/app/pull/5",
    };
    const onboardPull: PullRef = {
      ...typoPull,
      number: 9,
      title: "Onboard to Lore",
      branch: "lore/onboard/1a2b3c4d",
      url: "https://github.com/re-cinq/app/pull/9",
    };
    const recorded: string[][] = [];
    const deps: UnlinkedOnboardingDeps = {
      projectFor: async (target) => ({
        pulls: { listMergedSince: async () => [typoPull, onboardPull] },
        repo: { defaultBranch: async () => "main" },
        settings: new Settings(target.full_name, new InMemorySettings()),
      }),
      recordOnboardingMerged: async (id, url) => {
        recorded.push([id, url]);
      },
    };

    expect({
      marked: await sweepUnlinkedOnboardingRepos([repo], deps),
      recorded,
    }).toEqual({
      marked: 1,
      recorded: [["repo-1", "https://github.com/re-cinq/app/pull/9"]],
    });
  });

  it("leaves re-cinq/app unmarked when the only merged pull requests come from fix/typo and lore-onboard-notes", async () => {
    const repo = {
      id: "repo-1",
      full_name: "re-cinq/app",
      onboarded_at: "2026-11-20T10:00:00Z",
    };
    const typoPull: PullRef = {
      repo: "re-cinq/app",
      number: 5,
      title: "Fix typo",
      branch: "fix/typo",
      state: "merged",
      labels: [],
      url: "https://github.com/re-cinq/app/pull/5",
    };
    const notesPull: PullRef = {
      ...typoPull,
      number: 9,
      title: "Onboarding notes",
      branch: "lore-onboard-notes",
      url: "https://github.com/re-cinq/app/pull/9",
    };
    const recorded: string[][] = [];
    const deps: UnlinkedOnboardingDeps = {
      projectFor: async (target) => ({
        pulls: { listMergedSince: async () => [typoPull, notesPull] },
        repo: { defaultBranch: async () => "main" },
        settings: new Settings(target.full_name, new InMemorySettings()),
      }),
      recordOnboardingMerged: async (id, url) => {
        recorded.push([id, url]);
      },
    };

    expect({
      marked: await sweepUnlinkedOnboardingRepos([repo], deps),
      recorded,
    }).toEqual({ marked: 0, recorded: [] });
  });
});
