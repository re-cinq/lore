import { zodResponse } from "../../http/zod-response.js";
import { z } from "zod";
/** The commit whose line numbering the graph's ranges are expressed in (needed for diff validation). */

import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import type { TracePort } from "@re-cinq/lore-shared/project/trace/trace-port.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { failureReason } from "./impact-failure.js";
import { impactTrace, type PoolGetter } from "./impact-trace.js";

// Shared object (hapi serializes to JSON, never hands to caller).
const UNSTAMPED = { graphCommit: null, graphCommitAt: null, source: "none" };

/** The commit a repo's impact reports are measured against. */
const ImpactBaseSchema = z.record(z.string(), z.unknown());

export function impactBaseRoute(getPool: PoolGetter): ServerRoute {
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

/** A repo whose store holds no coverage it can vouch for, a backend with no readable store, or a store that will not answer, reads as unstamped rather than as an error — impact is advisory, and a failing baseline must not red-light a PR. The baseline is the commit the store answering the coverage reads recorded once the coverage was written: Dgraph's `Repo.trace_commit`, or the commit the Utopia coverage mirror recorded after a push that held. */
async function serveImpactBase(
  getPool: PoolGetter,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const repo = `${request.params.owner}/${request.params.repo}`;

  try {
    const { trace } = await impactTrace(getPool, repo);

    return h.response(trace ? await stampedBase(trace, repo) : UNSTAMPED);
  } catch (err) {
    console.error(
      `[impact] baseline read failed for ${repo}: ${failureReason(err)}`,
    );

    return h.response(UNSTAMPED);
  }
}

/** The store's baseline in wire shape. */
async function stampedBase(trace: TracePort, repo: string) {
  const baseline = await trace.coverageBaseline(repo);

  return baseline.commit
    ? {
        graphCommit: baseline.commit,
        graphCommitAt: baseline.at,
        source: baseline.source,
      }
    : UNSTAMPED;
}
