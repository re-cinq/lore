// The two things repo access needs from outside: GitHub's word on a person's permission, asked as Lore's App, and the session row that remembers a repo once it was granted.

import type { Pool } from "pg";
import { PgGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-pg.js";
import {
  buildOctokit,
  installationIdFor,
} from "@re-cinq/lore-shared/project/lib/platform-github-auth.js";

/** GitHub's base roles with `maintain` told apart from write; `triage` reads as read. */
export type RepoPermission = "admin" | "maintain" | "write" | "read" | "none";

export interface RepoAccessPorts {
  /** What GitHub says the person may do in the repo today, asked with the person's own Step 3 token when one is stored, else Lore's own App. */
  permissionOf(
    login: string,
    repo: string,
    tokenHash?: string,
  ): Promise<RepoPermission>;
  /** Adds the repo to the session's list, so the next question needs no call to GitHub. */
  remember(tokenHash: string, repo: string): Promise<void>;
  now(): number;
}

/** What GitHub answers in `permission`, where `maintain` reads as write. */
const BASE_PERMISSIONS: readonly RepoPermission[] = [
  "admin",
  "write",
  "read",
  "none",
];

/** The environment that acts as the signed-in person (their own Step 3 token), or undefined when the App stays the actor. */
export type PersonEnv = (
  pool: Pool,
  tokenHash: string,
) => Promise<NodeJS.ProcessEnv | undefined>;

/** The person's own token could not be read: the question is not put to GitHub at all, and the caller fails rather than guess a level. */
export class PersonTokenUnavailable extends Error {}

export function repoAccessPorts(
  getPool: () => Pool | null,
  env: NodeJS.ProcessEnv = process.env,
  personEnv?: PersonEnv,
): RepoAccessPorts {
  const step3Env = env.LORE_USER_TOKEN_ENCRYPTION_KEY ? personEnv : undefined;

  return {
    permissionOf: async (login, repo, tokenHash) =>
      permissionOnGitHub(
        await askingEnv(getPool(), env, tokenHash, step3Env),
        login,
        repo,
        getPool(),
      ).catch(noneWhenUnknown),
    remember: (tokenHash, repo) => rememberRepo(getPool(), tokenHash, repo),
    now: Date.now,
  };
}

/** From Step 3 the person's own token asks; without Step 3 tokens configured the App does (Step 2). A person whose token cannot be read rejects rather than falling back to the App. */
async function askingEnv(
  pool: Pool | null,
  env: NodeJS.ProcessEnv,
  tokenHash: string | undefined,
  personEnv: PersonEnv | undefined,
): Promise<NodeJS.ProcessEnv> {
  if (!pool || !tokenHash || !personEnv) {
    return env;
  }

  try {
    return (await personEnv(pool, tokenHash)) ?? env;
  } catch (err) {
    throw new PersonTokenUnavailable((err as Error).message);
  }
}

/** `GET /repos/{owner}/{repo}/collaborators/{username}/permission` with the installation's token (Metadata: read). An answer that is not one of GitHub's four base permissions is `none`. */
async function permissionOnGitHub(
  env: NodeJS.ProcessEnv,
  login: string,
  repo: string,
  pool: Pool | null,
): Promise<RepoPermission> {
  const parsed = ownerAndNameOf(repo);

  if (!parsed) {
    return "none";
  }
  const { repos } = (await octokitForRepo(env, repo, pool)).rest;
  const { data: level } = await repos.getCollaboratorPermissionLevel({
    owner: parsed.owner,
    repo: parsed.name,
    username: login,
  });

  return permissionIn(level);
}

interface CollaboratorLevel {
  permission: string;
  role_name?: string;
  user?: { permissions?: { maintain?: boolean } } | null;
}

/** A maintainer is `write` in the base permission, which only `maintains` tells apart. */
function permissionIn(level: CollaboratorLevel): RepoPermission {
  const base = BASE_PERMISSIONS.find((known) => known === level.permission);

  return base === "write" && maintains(level) ? "maintain" : (base ?? "none");
}

/** The role's name says so, or for a custom role, which has a name of its own, the person's `maintain` flag. */
function maintains({ role_name, user }: CollaboratorLevel): boolean {
  return role_name === "maintain" || user?.permissions?.maintain === true;
}

const REPO_NAME_FORMAT = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const DOT_SEGMENTS = new Set([".", ".."]);

function ownerAndNameOf(repo: string): { owner: string; name: string } | null {
  if (!REPO_NAME_FORMAT.test(repo)) {
    return null;
  }
  const [owner, name] = repo.split("/");

  return DOT_SEGMENTS.has(owner) || DOT_SEGMENTS.has(name)
    ? null
    : { owner, name };
}

async function octokitForRepo(
  env: NodeJS.ProcessEnv,
  repo: string,
  pool: Pool | null,
) {
  const installationId = pool
    ? await installationIdFor(new PgGithubInstallations(pool), repo, env)
    : undefined;

  return buildOctokit(env, {}, installationId);
}

/** A repo or person GitHub does not know is `none`; any other failure is the caller's to refuse on. */
function noneWhenUnknown(err: unknown): RepoPermission {
  if ((err as { status?: number }).status === 404) {
    return "none";
  }
  throw err;
}

async function rememberRepo(
  pool: Pool | null,
  tokenHash: string,
  repo: string,
): Promise<void> {
  await pool?.query(
    `UPDATE pipeline.api_tokens SET repos = array_append(repos, $2)
       WHERE token_hash = $1 AND kind = 'user'
         AND NOT (lower($2) = ANY (SELECT lower(known) FROM unnest(repos) AS known))`,
    [tokenHash, repo],
  );
}
