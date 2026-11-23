import { zodResponse } from "../../http/zod-response.js";
import { z } from "zod";
/** The commit whose line numbering the graph's ranges are expressed in (needed for diff validation). */

import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { createDgraphClient, readGraphBaseline } from "@re-cinq/lore-shared";
import type { Pool } from "pg";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { failureReason } from "./impact-failure.js";

// Shared object (hapi serializes to JSON, never hands to caller).
const UNSTAMPED = { graphCommit: null, graphCommitAt: null, source: "none" };

/** The commit a repo's impact reports are measured against. */
const ImpactBaseSchema = z.record(z.string(), z.unknown());

type Dgraph = NonNullable<ReturnType<typeof createDgraphClient>>;

export function impactBaseRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/{owner}/{repo}/impact/base",
    options: zodResponse(
      { ...bearerScope("read"), ...repoLevel("read") },
      ImpactBaseSchema,
      {
        name: "ImpactBase",
        description: "The stamped base commit, or unstamped",
      },
    ),
    handler: (request, h) => serveImpactBase(getPool, request, h),
  };
}

/** A repo never stamped, or a store that will not answer, reads as unstamped rather than as an error — impact is advisory, and a failing baseline must not red-light a PR. With no graph the baseline is the commit the last default-branch test report was ingested at. */
async function serveImpactBase(
  getPool: () => Pool | null,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const repo = `${request.params.owner}/${request.params.repo}`;
  const dgraph = createDgraphClient(process.env);

  try {
    return h.response(
      dgraph
        ? await stampedBase(dgraph, repo)
        : await ingestedBase(getPool(), repo),
    );
  } catch (err) {
    console.error(
      `[impact] baseline read failed for ${repo}: ${failureReason(err)}`,
    );

    return h.response(UNSTAMPED);
  }
}

/** The test-report pointer of `pipeline.ingest_state`: the same commit a graph stamps when it projects that report. */
async function ingestedBase(pool: Pool | null, repo: string) {
  const rows = pool
    ? (
        await pool.query<{ commit_sha: string; updated_at: Date }>(
          `SELECT commit_sha, updated_at FROM pipeline.ingest_state
            WHERE repo = $1 AND kind = 'test-report'`,
          [repo],
        )
      ).rows
    : [];
  const row = rows.at(0);

  return row
    ? {
        graphCommit: row.commit_sha,
        graphCommitAt: new Date(row.updated_at).toISOString(),
        source: "ingest-state",
      }
    : UNSTAMPED;
}

/** The stamped baseline in wire shape. */
async function stampedBase(dgraph: Dgraph, repo: string) {
  const baseline = await readGraphBaseline(dgraph, repo);

  return {
    graphCommit: baseline.commit,
    graphCommitAt: baseline.at,
    source: baseline.source,
  };
}
