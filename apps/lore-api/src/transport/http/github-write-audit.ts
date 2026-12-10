import type { AuditPort } from "@re-cinq/lore-shared/project/audit/audit-port.js";
import type { Principal } from "./auth.js";

/** What a minted token wrote to GitHub through a station-service route. */
export interface GithubWrite {
  repo: string;
  route: string;
  target: string;
}

/** One `github_write` entry naming the minted token that wrote; a person and every other token write none. */
export async function auditGithubWrite(
  audit: AuditPort,
  principal: Principal,
  write: GithubWrite,
): Promise<void> {
  if (!principal.minted) {
    return;
  }
  const { repo, route, target } = write;

  await audit.write({
    event_type: "github_write",
    repo,
    actor: `token:${principal.tokenName}`,
    payload: { route, target },
  });
}
