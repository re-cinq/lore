import { zodResponse } from "../../http/zod-response.js";
/** POST /api/repos/:o/:r/impact — pre-merge spec-breakage query through the trace port `LORE_TRACE_BACKEND` selects; fail-soft when no store can be read. */

import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import {
  computeImpact,
  buildImpactAnnotations,
  buildImpactComment,
  type ChangedRange,
  type ChangedDoc,
  type ImpactBaseline,
  type ImpactReport,
} from "@re-cinq/lore-shared";
import type { TracePort } from "@re-cinq/lore-shared/project/trace/trace-port.js";
import { z } from "zod";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodValidate } from "../../http/zod-validate.js";
import { failureReason } from "./impact-failure.js";
import { impactTrace, type PoolGetter } from "./impact-trace.js";
import type { KnowledgeBackend } from "@re-cinq/lore-shared/knowledge-backend.js";
import { MAX_DOCUMENT_BODY_BYTES } from "@re-cinq/lore-shared/http/body-limits.js";

// Fail-soft: unknown files degrade to []; missing body coerces to {}.
const ImpactBody = z.preprocess(
  (v) => v ?? {},
  z.object({
    commit: z.string().optional(),
    base: z.string().optional(),
    graphCommit: z.string().nullish(),
    // Wire format; absent means protocol-1 client, server suppresses findings.
    protocol: z.number().optional(),
    files: z.unknown().optional(),
    // Head spec/ADR content (avoids GitHub round-trip on forks).
    docs: z.unknown().optional(),
  }),
);

type ImpactBody = z.infer<typeof ImpactBody>;

const UNAVAILABLE: ImpactReport = {
  status: "unavailable",
  statements: [],
  orphaned: [],
  testSelectors: [],
};

/** A change-impact report plus the PR annotations and comment it produced. */
const ImpactReportSchema = z.record(z.string(), z.unknown());

const IMPACT_OPTIONS = zodResponse(
  {
    ...bearerScope("write"),
    ...repoLevel("read"),
    payload: { maxBytes: MAX_DOCUMENT_BODY_BYTES },
    validate: { payload: zodValidate(ImpactBody) },
  },
  ImpactReportSchema,
  {
    name: "ImpactReport",
    description: "Coupled spec statements and orphans for a diff",
    errors: [400],
  },
);

export function impactRoute(getPool: PoolGetter): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/impact",
    options: IMPACT_OPTIONS,
    handler: (request, h) => serveImpact(getPool, request, h),
  };
}

/** A diff's coupled spec statements, plus the PR annotations and comment they render as. Annotations are produced only for an `ok` report: an unavailable graph must not annotate a PR with an empty finding set. */
async function serveImpact(
  getPool: PoolGetter,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const query = impactQueryOf(request);
  const { files } = query;
  const report = await safeComputeImpact(getPool, query);
  const annotations =
    report.status === "ok" ? buildImpactAnnotations(report, files) : [];
  const comment = buildImpactComment(report);

  return h.response({ ...report, annotations, comment });
}

/** The request as the check reads it: unknown files and docs degrade to none. */
function impactQueryOf(request: Request): ImpactQuery {
  const body = request.payload as ImpactBody;

  return {
    repo: `${request.params.owner}/${request.params.repo}`,
    files: Array.isArray(body.files) ? body.files : [],
    docs: Array.isArray(body.docs) ? body.docs : [],
    protocol: body.protocol,
    clientBaseline: body.graphCommit,
  };
}

interface ImpactQuery {
  repo: string;
  files: ChangedRange[];
  docs: ChangedDoc[];
  protocol: number | undefined;
  /** The `graphCommit` the client aligned its files against; absent when it sent none. */
  clientBaseline: string | null | undefined;
}

/** Never throws: no store to read is the expected fail-soft and logs nothing, a store that errors is logged. */
async function safeComputeImpact(
  getPool: PoolGetter,
  query: ImpactQuery,
): Promise<ImpactReport> {
  try {
    const { trace, backend } = await impactTrace(getPool, query.repo);

    return trace ? await impactFrom(trace, query, backend) : UNAVAILABLE;
  } catch (err) {
    console.error(
      `[impact] query failed for ${query.repo} (trace store reachable but errored): ${failureReason(err)}`,
    );

    return UNAVAILABLE;
  }
}

async function impactFrom(
  trace: TracePort,
  query: ImpactQuery,
  backend: KnowledgeBackend,
): Promise<ImpactReport> {
  const { repo, files, docs, protocol, clientBaseline } = query;
  const started = performance.now();
  const report = await computeImpact(trace, repo, files, {
    docs,
    protocol,
    baseline: await baselineOf(trace, repo),
    clientBaseline,
  });

  logTiming(query, report, backend, performance.now() - started);

  return report;
}

/** Under a backend that reads Utopia, one debug line saying how long the report took and how much it read, so the time can be compared with Dgraph's on the comparison day. */
function logTiming(
  query: ImpactQuery,
  report: ImpactReport,
  backend: KnowledgeBackend,
  ms: number,
) {
  if (backend === "lore") {
    return;
  }
  console.debug(
    `[impact] ${query.repo} under ${backend}: ${query.files.length} file(s), ${query.docs.length} doc(s), ${report.statements.length} statement(s) in ${Math.round(ms)}ms`,
  );
}

/** A baseline that cannot be read reads as none, as `GET …/impact/base` answers it: the line-precise lookups are skipped and the report says why. The files whose definitions the store mirrored after it travel with it. */
async function baselineOf(
  trace: TracePort,
  repo: string,
): Promise<ImpactBaseline> {
  try {
    const { commit, at, movedFiles } = await trace.coverageBaseline(repo);

    return { commit, at, ...(movedFiles ? { movedFiles } : {}) };
  } catch (err) {
    console.error(
      `[impact] baseline read failed for ${repo}: ${failureReason(err)}`,
    );

    return { commit: null, at: null };
  }
}
