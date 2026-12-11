// What a seeded repository holds of its git data: branches, files, commits, comparisons, pull requests and checks.

import { z } from "zod";

const ChangedFile = z.strictObject({
  filename: z.string(),
  status: z.string(),
});

const SeedCommit = z.strictObject({
  sha: z.string().min(1),
  message: z.string(),
  date: z.string(),
  /** The shas of the commit's parents; none for a root commit. */
  parents: z.array(z.string()).default([]),
  /** The login that wrote the commit; none answers null. */
  author: z.string().optional(),
  /** The files the commit changed; none when not named. */
  files: z.array(ChangedFile).default([]),
});

const SeedComparison = z.strictObject({
  ahead: z.int(),
  behind: z.int(),
  files: z.array(ChangedFile).default([]),
});

const SeedPull = z.strictObject({
  number: z.int().positive(),
  title: z.string(),
  state: z.enum(["open", "closed", "merged"]),
  branch: z.string(),
  baseBranch: z.string().nullable().default(null),
  headSha: z.string().nullable().default(null),
  draft: z.boolean().optional(),
  author: z.string().nullable().default(null),
  body: z.string().nullable().default(null),
  createdAt: z.string().nullable().default(null),
  mergedAt: z.string().nullable().default(null),
  closedAt: z.string().nullable().default(null),
  labels: z.array(z.string()).default([]),
});

const SeedChecks = z.strictObject({
  checkRuns: z
    .array(
      z.strictObject({
        id: z.int(),
        name: z.string(),
        status: z.string(),
        conclusion: z.string().nullable(),
        app: z.string().nullable(),
      }),
    )
    .default([]),
  statuses: z
    .array(
      z.strictObject({
        context: z.string(),
        state: z.string(),
        description: z.string().nullable(),
        targetUrl: z.string().nullable(),
      }),
    )
    .default([]),
});

export const SeedGit = z.strictObject({
  defaultBranch: z.string().default("main"),
  visibility: z.enum(["public", "private", "internal"]).default("private"),
  /** The sha each branch points at. */
  branches: z.record(z.string(), z.string()).default({}),
  /** The text of each file, by ref and then path. */
  files: z.record(z.string(), z.record(z.string(), z.string())).default({}),
  /** The sha each tag points at. */
  tags: z.record(z.string(), z.string()).default({}),
  /** The commits of each ref, newest first. */
  commits: z.record(z.string(), z.array(SeedCommit)).default({}),
  /** What each `base...head` pair is apart by. */
  comparisons: z.record(z.string(), SeedComparison).default({}),
  pulls: z.array(SeedPull).default([]),
  /** The checks of each ref. */
  checks: z.record(z.string(), SeedChecks).default({}),
});

export type GitSeed = z.output<typeof SeedGit>;
export type GitCommitSeed = z.output<typeof SeedCommit>;
export type GitPullSeed = GitSeed["pulls"][number];

const UNSEEDED_GIT: GitSeed = SeedGit.parse({});

/** A repository's git seed, or the defaults of one that names none. */
export function gitOf({ git }: { git?: GitSeed }): GitSeed {
  return git ?? UNSEEDED_GIT;
}
