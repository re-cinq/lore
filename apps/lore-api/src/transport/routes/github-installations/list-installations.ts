import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import type { Pool } from "pg";
import { z } from "zod";
import { toRow } from "@re-cinq/lore-shared/lib/row.js";
import {
  GITHUB_INSTALLATION_COLUMNS,
  type GithubInstallation,
} from "@re-cinq/lore-shared/models/github-installation.js";
import { PgGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-pg.js";
import type { GithubInstallationsRepository } from "@re-cinq/lore-shared/project/github-installations/github-installations-port.js";
import { zodResponse } from "../../http/zod-response.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { withPool } from "../with-pool.js";
import { orgAllowlistFrom } from "../auth/oauth-config.js";
import { GithubInstallationWire } from "./record-installation.js";

const RecordedInstallationListEntry = GithubInstallationWire.extend({
  connection_state: z.enum(["connected", "suspended"]),
});

const UnconnectedOrganizationListEntry = z.object({
  account_login: z.string(),
  connection_state: z.literal("not_connected"),
});

const InstallationListEntry = z.union([
  RecordedInstallationListEntry,
  UnconnectedOrganizationListEntry,
]);

type InstallationListEntry = z.infer<typeof InstallationListEntry>;

/** The accounts Lore is connected to (specs/4-ux-repo-onboarding FR-8) plus every allowlisted organization with no recorded installation, marked not connected (specs/github-decides-repo-access FR-594), ordered by account login. */
export async function handleListInstallations(deps: {
  installations: GithubInstallationsRepository;
  allowlist: readonly string[];
}): Promise<{ code: 200; body: InstallationListEntry[] }> {
  const installations = await deps.installations.list();
  const connected = installations.map(toRecordedEntry);
  const unconnected = unconnectedEntries(deps.allowlist, installations);

  return {
    code: 200,
    body: [...connected, ...unconnected].sort((a, b) =>
      a.account_login.localeCompare(b.account_login),
    ),
  };
}

function toRecordedEntry(
  installation: GithubInstallation,
): InstallationListEntry {
  return RecordedInstallationListEntry.parse({
    ...toRow(GITHUB_INSTALLATION_COLUMNS, installation),
    connection_state:
      installation.suspendedAt === null ? "connected" : "suspended",
  });
}

function unconnectedEntries(
  allowlist: readonly string[],
  installations: readonly GithubInstallation[],
): InstallationListEntry[] {
  const recorded = new Set(
    installations.map((installation) =>
      installation.accountLogin.toLowerCase(),
    ),
  );

  return [...new Set(allowlist.map((login) => login.toLowerCase()))]
    .filter((login) => !recorded.has(login))
    .map((login) => ({
      account_login: login,
      connection_state: "not_connected",
    }));
}

const LIST_INSTALLATIONS_OPTIONS = zodResponse(
  { ...bearerScope("read") },
  z.array(InstallationListEntry),
  {
    name: "GithubInstallations",
    description:
      "Every connected GitHub account and every allowlisted organization without an installation, ordered by account login",
  },
);

/** GET /api/github/installations — the connected accounts the Connect GitHub page lists. Read scope: an org's login is not a secret. */
export function githubInstallationsListRoute(
  getPool: () => Pool | null,
): ServerRoute {
  return {
    method: "GET",
    path: "/api/github/installations",
    options: LIST_INSTALLATIONS_OPTIONS,
    handler: withPool(getPool, serveListInstallations),
  };
}

async function serveListInstallations(
  pool: Pool,
  _request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const result = await handleListInstallations({
    installations: new PgGithubInstallations(pool),
    allowlist: orgAllowlistFrom(process.env),
  });

  return h.response(result.body).code(result.code);
}
