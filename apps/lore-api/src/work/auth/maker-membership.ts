// Whether the person behind a session or a minted token is still an active member of the org: asked of GitHub as Lore's App once the last answer is five minutes old or their repository list is about to be read again, and a removed person loses every token and session they hold (FR-040, FR-236 to FR-238, FR-045, FR-046, FR-048, FR-049).

import { revokePersonAccess } from "./person-access.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { githubOrgs } from "@re-cinq/lore-shared/github-orgs.js";
import { buildOctokit } from "@re-cinq/lore-shared/project/lib/platform-github-auth.js";
import { PgGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-pg.js";
import type { Pool } from "pg";

/** How long an answer about a person is believed (FR-045, FR-236). */
export const MAKER_ANSWER_TTL_MS = 5 * 60_000;

export interface MintedTokenMaker {
  githubId: number;
  login: string | null;
  /** The newest of the last answer and the row's own creation, which the sign-in vouched for. */
  answeredAt: Date;
  /** The session's repository list is read again on this request, which asks GitHub about the person too (FR-040). */
  listRefreshDue?: boolean;
}

export type MembershipOf = (login: string) => Promise<boolean>;

/** True while the person may keep using the session or token; false once they were found no longer active, with every token and session of theirs revoked. A GitHub 403 or any failure to ask is a fault of the install: it throws 502 and neither admits nor revokes (FR-043, FR-142, FR-042, FR-240). */
export async function makerStillMember(
  pool: Pool,
  maker: MintedTokenMaker,
  isMember?: MembershipOf,
  now: number = Date.now(),
): Promise<boolean> {
  if (!needsAsking(maker, now)) {
    return true;
  }
  const member = await askedOrInstallFault(
    isMember ?? ((login) => activeMemberOfOrg(pool, login)),
    maker.login ?? "",
  );

  await (member ? stampAnswer : revokePersonAccess)(pool, maker.githubId);

  return member;
}

function needsAsking(maker: MintedTokenMaker, now: number): boolean {
  const stale =
    maker.listRefreshDue === true ||
    now - maker.answeredAt.getTime() >= MAKER_ANSWER_TTL_MS;

  return stale && connectedOrgs().length > 0 && Boolean(maker.login);
}

async function stampAnswer(pool: Pool, githubId: number): Promise<void> {
  await pool.query(
    `UPDATE pipeline.api_tokens SET membership_checked_at = now()
       WHERE github_id = $1`,
    [githubId],
  );
}

async function askedOrInstallFault(
  isMember: MembershipOf,
  login: string,
): Promise<boolean> {
  try {
    return await isMember(login);
  } catch (err) {
    console.warn(
      `[maker-membership] GitHub could not say whether ${login} is still in the org: ${(err as Error).message}`,
    );
    throw apiError(502)("GitHub could not confirm org membership");
  }
}

const inFlightAnswers = new WeakMap<Pool, Map<string, Promise<boolean>>>();

/** Active in any connected organization with an active installation; one failure to ask throws, so a fault is never read as a removal. Concurrent askers for the same person on one pool share one lookup, which is forgotten once settled so the next refresh asks again (FR-563). */
function activeMemberOfOrg(pool: Pool, login: string): Promise<boolean> {
  const pending =
    inFlightAnswers.get(pool) ?? new Map<string, Promise<boolean>>();

  inFlightAnswers.set(pool, pending);
  const shared = pending.get(login);

  if (shared) {
    return shared;
  }
  const asked = askEveryOrg(pool, login).finally(() => pending.delete(login));

  pending.set(login, asked);

  return asked;
}

async function askEveryOrg(pool: Pool, login: string): Promise<boolean> {
  for (const { org, installationId } of await activeConnectedOrgs(pool)) {
    if (await activeMemberOf(org, installationId, login)) {
      return true;
    }
  }

  return false;
}

interface ConnectedOrg {
  org: string;
  installationId: string | undefined;
}

/** The connected organizations whose installation is still active: once installations are recorded, one suspended or uninstalled no longer vouches for anyone (FR-564); with no recorded rows, only a single-organization install falls back to GITHUB_APP_INSTALLATION_ID (FR-561). */
async function activeConnectedOrgs(pool: Pool): Promise<ConnectedOrg[]> {
  const orgs = connectedOrgs();
  const recorded = await new PgGithubInstallations(pool).list();

  if (recorded.length === 0) {
    return singleOrgFallback(orgs);
  }
  const active = new Map(
    recorded
      .filter((entry) => entry.suspendedAt === null)
      .map((entry) => [entry.accountLogin.toLowerCase(), entry.installationId]),
  );

  return orgs.flatMap((org) => {
    const installationId = active.get(org);

    return installationId === undefined ? [] : [{ org, installationId }];
  });
}

function singleOrgFallback(orgs: string[]): ConnectedOrg[] {
  if (orgs.length > 1) {
    return [];
  }

  return orgs.map((org) => ({
    org,
    installationId: process.env.GITHUB_APP_INSTALLATION_ID || undefined,
  }));
}

/** The operator's allowlist, read through the install's one rule (`githubOrgs`, FR-579). */
export function connectedOrgs(env: NodeJS.ProcessEnv = process.env): string[] {
  return githubOrgs(env);
}

/** `GET /orgs/{org}/memberships/{login}` with the installation's token; a 404 is a person who is not in the org, any other failure throws. */
export async function activeMemberOf(
  org: string,
  installationId: string | undefined,
  login: string,
): Promise<boolean> {
  const { rest } = await buildOctokit(process.env, {}, installationId);

  try {
    const { data: membership } = await rest.orgs.getMembershipForUser({
      org,
      username: login,
    });

    return membership.state === "active";
  } catch (err) {
    if ((err as { status?: number }).status === 404) {
      return false;
    }
    throw err;
  }
}
