import { errorMessage } from "@re-cinq/lore-shared";
import { rethrowBoom } from "@re-cinq/lore-shared/http/api-error.js";
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import { enforceNotAMirror } from "../../../work/repo/enforce-not-a-mirror.js";
import { PgSettings } from "@re-cinq/lore-shared/project/settings/settings-pg.js";
import { enforceInstallationActive } from "../../../work/repo/enforce-installation-active.js";
import { PgGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-pg.js";
import { onboardRepo } from "../../../work/repo/repo-onboard.js";
import { productionRevalidateDeps } from "./revalidate-deps.js";
import { revalidateOnUpdate } from "../../../work/repo/revalidate-on-update.js";
import { zodResponse } from "../../http/zod-response.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { actingEnv } from "../../http/acting-env.js";
import { enforceRepoOpen, repoLevel } from "../../http/repo-guard.js";
import { zodValidate } from "../../http/zod-validate.js";
import { withPool } from "../with-pool.js";
import { OkFalse, OkTrue } from "../../http/ok-schema.js";

const OnboardBody = z.object({
  repo: z
    .string()
    .includes("/", { message: "required: repo (owner/name format)" }),
  /** Repair pass over an already-onboarded repo; waives only the already-onboarded block, never in-flight/open-PR. */
  reonboard: z.boolean().optional(),
});

type OnboardBody = z.infer<typeof OnboardBody>;

// A 409 refusal is existing state, not a failure — declared as a shape (block + holding task), not an error string.
const OnboardResultSchema = z.union([
  z.object({
    repo_id: z.string(),
    task_id: z.string(),
    status: z.string(),
    webhook: z.union([
      z.object({
        ok: OkTrue,
        hookId: z.number(),
        created: z.boolean(),
      }),
      z.object({
        ok: OkFalse,
        reason: z.string(),
        detail: z.string().optional(),
      }),
    ]),
  }),
  z.object({
    blocked: z.string(),
    error: z.string(),
    task_id: z.string().nullable(),
  }),
]);

export function onboardRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "POST",
    path: "/api/onboard",
    options: zodResponse(
      {
        ...bearerScope("admin"),
        ...repoLevel("admin", { from: "payload", name: "repo" }),
        validate: { payload: zodValidate(OnboardBody) },
      },
      OnboardResultSchema,
      {
        name: "OnboardResult",
        description: "The queued onboarding, or the block that refused it",
        errors: [400, 403, 409],
      },
    ),
    handler: withPool(getPool, serveOnboard),
  };
}

/** Queues a repo's onboarding, or reports the block that refused it. Duplicate protection lives here rather than on the trust ladder — onboarding is allowed at every tier, but only once. */
async function serveOnboard(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  try {
    const result = await queueOnboard(pool, request);

    // A guarded refusal is existing state, not a failure — 409 tells it apart from a broken onboarding.
    return "blocked" in result
      ? h.response(result).code(409)
      : h.response(result);
  } catch (err) {
    // A refusal already carries its status; only an unexpected failure is this block's to shape.
    rethrowBoom(err);
    console.error("[onboard] API error:", errorMessage(err));

    return h.response({ error: errorMessage(err) }).code(500);
  }
}

async function queueOnboard(pool: Pool, request: Request) {
  const { repo, reonboard } = request.payload as OnboardBody;

  await enforceRepoOpen(request, repo, "admin");
  await enforceNotAMirror(new PgSettings(pool), repo);
  await enforceInstallationActive(new PgGithubInstallations(pool), repo);
  const env = await actingEnv(request, pool);

  const result = await onboardRepo(pool, repo, {
    reonboard,
    env,
    startedBy: startedByOf(request),
  });

  // Not awaited: the check waits up to a minute for GitHub's ping.
  if (reonboard && !("blocked" in result)) {
    void revalidateOnUpdate(productionRevalidateDeps(pool), repo);
  }

  return result;
}

/** A signed-in person starts the run as themselves; a machine caller has no person to name (FR-215). */
function startedByOf(request: Request): string {
  const { user } = principalOf(request);

  return user === null ? "schedule" : `person:${user.githubId}`;
}
