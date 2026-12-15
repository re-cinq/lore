import type { Pool } from "pg";
import type { ResponseToolkit, ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import {
  utopiaAutoSetupConfigured,
  type KnowledgeBase,
} from "@re-cinq/lore-shared/utopia/utopia-client.js";
import { bearerScope } from "../../../http/bearer-scope.js";
import { repoLevel } from "../../../http/repo-guard.js";
import { zodResponse } from "../../../http/zod-response.js";
import { withPool } from "../../with-pool.js";
import {
  listUtopiaBases,
  type StoredBase,
} from "../../../../outbound/utopia/sources.js";
import { loreSession } from "../../../../work/utopia/setup/auto-setup.js";

const LinkableBasesSchema = z.object({
  bases: z.array(z.object({ kb_id: z.string(), name: z.string() })),
});

const OPTIONS = zodResponse(
  { ...bearerScope("read"), ...repoLevel("write") },
  LinkableBasesSchema,
  {
    name: "UtopiaLinkableBases",
    description:
      "The Utopia knowledge bases Lore's token can read that no repository mirrors and that are not the org memory base: what a repository's cross-repo context may link (settings.cross_repo_kbs). Empty when lore-api has no Utopia token or workspace.",
  },
);

/** GET /api/repos/{owner}/{repo}/utopia/linkable-bases — the workspace's bases that Lore did not set up, by name. */
export function utopiaLinkableBasesRoute(
  getPool: () => Pool | null,
): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/{owner}/{repo}/utopia/linkable-bases",
    options: OPTIONS,
    handler: withPool(getPool, serveLinkableBases),
  };
}

async function serveLinkableBases(
  pool: Pool,
  _request: unknown,
  h: ResponseToolkit,
) {
  if (!utopiaAutoSetupConfigured(process.env)) {
    return h.response({ bases: [] });
  }
  const [workspaceBases, stored] = await Promise.all([
    loreSession(process.env).listKnowledgeBases(
      process.env.UTOPIA_WORKSPACE_ID!,
    ),
    listUtopiaBases(pool),
  ]);

  return h.response({ bases: linkableBases(workspaceBases, stored) });
}

/** The workspace's bases that Lore holds no row for, as id and name, in name order. */
export function linkableBases(
  workspaceBases: KnowledgeBase[],
  stored: StoredBase[],
): { kb_id: string; name: string }[] {
  const storedIds = new Set(stored.map((base) => base.kb_id));

  return workspaceBases
    .filter((base) => !storedIds.has(base.id))
    .map((base) => ({ kb_id: base.id, name: base.name }))
    .sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
}
