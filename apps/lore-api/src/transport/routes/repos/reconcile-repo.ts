import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { Pool } from "pg";
import type { ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import { setRepoVariable } from "@re-cinq/lore-shared/project/lib/platform-github-repo-config.js";
import {
  zodResponse,
  type ZodResponseOptions,
} from "../../http/zod-response.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { actingOctokit } from "../../http/acting-project.js";
import { sharedTokenWithdrawn } from "../../http/shared-token-use.js";
import { withPool, type PooledHandler } from "../with-pool.js";
import {
  buildOctokit,
  installationIdFor,
} from "@re-cinq/lore-shared/project/lib/platform-github-auth.js";
import { resolveInstallations } from "../../../outbound/github-client-auth.js";
import { ciAuthMode } from "../../../work/ci-auth-mode.js";
import { ensureLoreWebhook } from "../../../work/webhook/webhook-ensure.js";
import { repositoryMovesOn } from "../../../work/repo/repository-moves.js";
import {
  reconcileRepo,
  type ReconcileDeps,
} from "../../../work/repo/reconcile-repo.js";

const ReconcileSchema = z.object({
  webhook: z.enum(["moved", "pending", "failed"]),
  ci_auth: z.enum(["kept", "set", "failed"]),
  errors: z.array(z.string()),
  shared_token_withdrawn: z.boolean(),
});

const OPTIONS = { ...bearerScope("admin"), ...repoLevel("admin") };

const DOC: ZodResponseOptions = {
  name: "RepoReconcile",
  status: 200,
  description:
    "What the reconciliation job did for the repository: its webhook step and its LORE_CI_AUTH step, each reported on its own, and whether the shared admin token is withdrawn (lore-api's environment holds none)",
  errors: [404],
};

const READ_ROW =
  "SELECT webhook_moved, ci_auth_mode, last_error FROM lore.repos WHERE lower(full_name) = lower($1)";
const RECORD_MODE =
  "UPDATE lore.repos SET ci_auth_mode = $2 WHERE lower(full_name) = lower($1) AND ci_auth_mode IS NULL";

const RECORD_ERROR =
  "UPDATE lore.repos SET last_error = $2 WHERE lower(full_name) = lower($1)";

type ReconcileRow = NonNullable<Awaited<ReturnType<ReconcileDeps["readRow"]>>>;

/** POST /api/repos/{owner}/{repo}/reconcile — move one repository's webhook and LORE_CI_AUTH variable (FR-241, FR-242, FR-449). */
export function reconcileRepoRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/reconcile",
    options: zodResponse(OPTIONS, ReconcileSchema, DOC),
    handler: withPool(getPool, serveReconcile),
  };
}

const serveReconcile: PooledHandler = async (pool, request, h) => {
  enforceTrue(
    repositoryMovesOn(process.env),
    apiError(503),
    "repository_moves_off",
  );
  const repo = `${request.params.owner}/${request.params.repo}`;
  const answer = await reconcileRepo(reconcileDeps(pool, repo));

  // FR-531: the stations job holds no copy of this environment, so the answer it already reads tells it.
  return answer
    ? h.response({ ...answer, shared_token_withdrawn: sharedTokenWithdrawn() })
    : h.response({ error: "Not Found" }).code(404);
};

function reconcileDeps(pool: Pool, repo: string): ReconcileDeps {
  let client: ReturnType<typeof appClient> | undefined;
  const octokit = () =>
    (client ??= actingOctokit(pool, () => appClient(pool, repo)));

  return {
    readRow: async () =>
      (await pool.query<ReconcileRow>(READ_ROW, [repo])).rows[0] ?? null,
    ensureWebhook: async () => ensureLoreWebhook(repo, await octokit(), pool),
    setVariable: async (name, value) =>
      setRepoVariable(await octokit(), repo, name, value),
    mode: () => ciAuthMode(process.env),
    recordMode: async (mode) => {
      await pool.query(RECORD_MODE, [repo, mode]);
    },
    recordError: async (error) => {
      await pool.query(RECORD_ERROR, [repo, error]);
    },
  };
}

/** The App client any caller but a person reconciles with: one for both steps, without the client-side write throttle, which would queue the few writes of a repository seconds apart. */
async function appClient(pool: Pool, repo: string) {
  const installationId = await installationIdFor(
    resolveInstallations(pool),
    repo,
    process.env,
  );

  return buildOctokit(
    process.env,
    { throttle: { enabled: false } },
    installationId,
  );
}
