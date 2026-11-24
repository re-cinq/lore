import { zodResponse } from "../../http/zod-response.js";
import { errorMessage } from "@re-cinq/lore-shared";
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import { utopiaConfigured } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import { ingestFiles } from "../../../work/spec-trace/ingest.js";
import { ingestedDocMirror } from "../../../work/utopia/docs/ingested-doc-mirror.js";
import { reconcileOrphanChunks } from "../../../work/chunks/reconcile-orphans.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { onboardedRepoLevel } from "../../http/onboarded-repo-guard.js";
import { zodValidate } from "../../http/zod-validate.js";
import { withPool } from "../with-pool.js";

const IngestBody = z.object({
  files: z.array(
    z.union([z.string(), z.object({ path: z.string(), content: z.string() })]),
  ),
  repo: z.string().min(1),
  commit: z.string().optional(),
});

type IngestBody = z.infer<typeof IngestBody>;

/** What the ingest wrote — counts per kind. */
const IngestResultSchema = z.record(z.string(), z.unknown());

export function ingestRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "POST",
    path: "/api/ingest",
    options: zodResponse(
      {
        ...bearerScope("write"),
        ...onboardedRepoLevel("write", { from: "payload", name: "repo" }),
        validate: { payload: zodValidate(IngestBody) },
      },
      IngestResultSchema,
      {
        name: "IngestResult",
        description: "What the ingest stored",
        errors: [400, 404],
      },
    ),
    handler: withPool(getPool, serveIngest),
  };
}

/** Stores posted content into a repo's context immediately, rather than waiting for the nightly pass. */
async function serveIngest(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  try {
    const { repo, commit } = request.payload as IngestBody;
    const result = await ingestPosted(pool, request.payload as IngestBody);

    if (anyFileLanded(result.results)) {
      await markIngested(pool, repo);
      // The store converges on the merge that changed the tree, so a rename's old path cannot outlive it. Merge-time ingest is the only ingestion path since #1880, which is why nothing was reconciling.
      void reconcileOrphanChunks(pool, repo, commit).catch((err) =>
        console.warn("[ingest] reconcile skipped:", errorMessage(err)),
      );
    }

    return h.response(result);
  } catch (err) {
    console.error("[ingest] API error:", errorMessage(err));

    return h.response({ error: errorMessage(err) }).code(500);
  }
}

function markIngested(pool: Pool, repo: string): Promise<void> {
  return pool
    .query(
      "UPDATE lore.repos SET last_ingested_at = now() WHERE full_name = $1",
      [repo],
    )
    .then(() => undefined);
}

/** Docs among the posted files are mirrored to Utopia once stored, on a deployment that has one. */
function ingestPosted(pool: Pool, { files, repo, commit }: IngestBody) {
  const sha = commit || "HEAD";

  return ingestFiles(pool, files, {
    repo,
    commit: sha,
    landed: utopiaConfigured() ? ingestedDocMirror(repo, sha) : undefined,
  });
}

/** True when at least one posted file actually changed the store — the gate on the re-link trigger. */
function anyFileLanded(results: unknown): boolean {
  return (
    Array.isArray(results) &&
    results.some(
      (r: { status?: string }) =>
        r.status === "ingested" || r.status === "deleted",
    )
  );
}
