import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { overlayBranchOf, type SpecTraceOutcome } from "@re-cinq/lore-shared";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { MAX_INGEST_DELTA_BODY_BYTES } from "@re-cinq/lore-shared/http/body-limits.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { z } from "zod";
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { bearerScope } from "../../http/bearer-scope.js";
import { onboardedRepoLevel } from "../../http/onboarded-repo-guard.js";
import { INGEST_DELTA_KINDS } from "./ingest-kinds.js";
import {
  defaultDeps,
  graphOrSkipped,
  type IngestDeltaDeps,
} from "./ingest-delta-deps.js";
import { applyDocDelta } from "./ingest-doc-delta.js";
import { goneTestFiles } from "./ingest-report-gone.js";
import { mirrorReportDelta } from "./ingest-report-mirror.js";
import {
  assertReportIdentity,
  saveReportEvidence,
  withListedResults,
} from "./report-evidence.js";
import {
  advanceStoredCommit,
  storedCommit,
  type DeltaCommit,
} from "./ingest-delta-state.js";
import { withPool } from "../with-pool.js";

export type { IngestDeltaDeps } from "./ingest-delta-deps.js";

/** POST incremental CI delta ingest; state advances by CAS (base_commit is observed state). */

const SHA = /^[0-9a-f]{7,40}$/;

/** A path as `git ls-files` lists it: relative to the repository root, so no leading slash and no `..` segment. */
const RepoPath = z
  .string()
  .max(4096)
  .regex(
    /^(?!\/)(?!(?:[^\0]*\/)?\.\.(?:\/|$))[^\0]+$/,
    "must be a path relative to the repository root",
  );

/** Far beyond the largest repository's index, and with paths of a few dozen bytes about the 16 MiB body cap. The runner holds the same number (`maxTrackedPaths`, apps/lore-code-trace/tracked.go) and sends no list past it: change both together. */
const MAX_TRACKED_PATHS = 500_000;

const IngestDeltaBody = z.object({
  kind: z.string(),
  commit: z.string().regex(SHA, "commit must be a hex sha"),
  base_commit: z.string().regex(SHA).nullable(),
  /** Chunk envelope for a payload too large for one body; absent = 1 of 1. */
  seq: z.number().int().min(1).optional(),
  total: z.number().int().min(1).optional(),
  /** The upload the chunk belongs to, the same for every chunk and retry of one send: a test report's chunk is kept once per upload. Absent from a runner that predates it. */
  upload: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/, "upload must be a short id")
    .optional(),
  /** Changed doc files, content inline — the runner has the tree. */
  files: z
    .array(z.object({ path: z.string(), content: z.string() }))
    .optional(),
  /** Paths deleted (or renamed away) since base_commit. */
  deleted: z.array(z.string()).optional(),
  /** Every path of the kind the tree holds, sent with a FULL ingest's last chunk: with no diff to name what went away, whatever the graph holds beyond this list is pruned. A test report's list is every path the tree tracks, as its rows can sit under any file. */
  present: z.array(z.string()).optional(),
  /** The paths git tracks at the commit that `present` does not already name, sent beside it with a FULL ingest's last chunk, empty when `present` names them all. With no graph store a full delta tombstones in Utopia each path Lore's ledger records as held that neither list names, so a file the repository still has, but that the kind's selection no longer picks, stays; a delta without it, from a runner that predates it, tombstones only `deleted`. */
  tracked: z.array(RepoPath).max(MAX_TRACKED_PATHS).optional(),
  /** Re-project doc files whose content hash is unchanged, and prune past the suspicious-tree fuse. */
  force: z.boolean().optional(),
  /** The incremental test report (`test-report` kind only). */
  report: z.unknown().optional().transform(withListedResults),
});

type IngestDeltaBody = z.infer<typeof IngestDeltaBody>;

const IngestDeltaResultSchema = z.object({
  kind: z.string(),
  commit: z.string(),
  /** "advanced" (pointer moved), "pending-chunks" (multi-part), "unrecorded" (unmigrated), "branch" (another branch's report, kept as evidence and projected nowhere; main's pointer untouched). */
  state: z.enum(["advanced", "pending-chunks", "unrecorded", "branch"]),
  projected: z.number(),
  deleted: z.number(),
  test_chunks: z.number(),
  pruned_test_files: z.number(),
});

const INGEST_DELTA_OPTIONS = zodResponse(
  {
    ...bearerScope("write"),
    ...onboardedRepoLevel("write"),
    payload: { maxBytes: MAX_INGEST_DELTA_BODY_BYTES },
    validate: { payload: zodValidate(IngestDeltaBody) },
  },
  IngestDeltaResultSchema,
  {
    name: "IngestDeltaResult",
    description: "What one incremental ingest delta changed in the graph",
    errors: [400, 404, 409],
  },
);

export function ingestDeltaRoute(
  getPool: () => Pool | null,
  deps: IngestDeltaDeps = defaultDeps(),
): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/ingest",
    options: INGEST_DELTA_OPTIONS,
    handler: withPool(getPool, (pool, request, h) =>
      serveIngestDelta(pool, graphOrSkipped(deps), request, h),
    ),
  };
}

/** Guard, then project — a default-branch delta settles the stored pointer after projecting, another branch's delta is kept as evidence and settles nothing. A refused delta writes nothing. A deployment with no graph store skips the projection and does the rest. */
async function serveIngestDelta(
  pool: Pool,
  deps: IngestDeltaDeps,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const body = request.payload as IngestDeltaBody;
  const repo = `${request.params.owner}/${request.params.repo}`;

  await assertDeltaAcceptable(pool, repo, body);

  const otherBranch = await otherBranchOfDelta(deps, repo, body);

  return h.response(
    otherBranch
      ? await branchDeltaResult(pool, repo, body)
      : await mainDeltaResult(pool, deps, repo, body),
  );
}

/** The branch a test-report delta describes when it is not the repo's default one — work in flight, which the graph does not keep (ADR-052, 2026-11-25). Doc deltas are main-only. */
async function otherBranchOfDelta(
  deps: IngestDeltaDeps,
  repo: string,
  body: IngestDeltaBody,
): Promise<string | undefined> {
  const reported = (body.report as { branch?: string } | undefined)?.branch;

  if (body.kind !== "test-report" || !reported) {
    return undefined;
  }

  return overlayBranchOf(reported, await deps.defaultBranch(repo));
}

/** Another branch's delta: its report is kept in `pipeline.test_reports` beside the default branch's, and nothing is projected or mirrored — not its tests, not its coverage, not main's test files, whose deleted paths are relative to main's commit, and not main's stored pointer. */
async function branchDeltaResult(
  pool: Pool,
  repo: string,
  body: IngestDeltaBody,
) {
  await saveReportEvidence(pool, repo, body);

  return {
    kind: body.kind,
    commit: body.commit,
    state: "branch" as const,
    projected: 0,
    deleted: 0,
    test_chunks: 0,
    pruned_test_files: 0,
  };
}

/** A default-branch delta: project it, THEN settle main's stored pointer, so a failed projection never moves the pointer past work that did not land. A settled delta also stamps the repo's `last_ingested_at`; a partial upload has not finished ingesting. */
async function mainDeltaResult(
  pool: Pool,
  deps: IngestDeltaDeps,
  repo: string,
  body: IngestDeltaBody,
) {
  const { reportOutcome, ...counts } = await applyDelta(deps, repo, body);

  await saveReportEvidence(pool, repo, body);
  const state = await settleDelta(pool, repo, body);

  if (state !== "pending-chunks") {
    await deps.markIngested(repo);
  }

  if (reportOutcome) {
    await recordSpecTraceIngest(deps, repo, body.commit, reportOutcome);
  }

  return { kind: body.kind, commit: body.commit, state, ...counts };
}

/** Every reason to refuse a delta BEFORE projecting any of it. The stale-base check is the race detection: two CI runs diffing the same base would each project against a commit the other has moved past, so the loser must re-fetch and re-diff. */
async function assertDeltaAcceptable(
  pool: Pool,
  repo: string,
  body: IngestDeltaBody,
): Promise<void> {
  assertKnownKind(body.kind);
  assertReportIdentity(body);

  const current = await storedCommit(pool, repo, body.kind);

  enforceTrue(
    current === body.base_commit,
    apiError(409, { current }),
    `stale base ${body.base_commit ?? "(none)"} — the stored commit has moved; re-fetch ingest-state and re-diff`,
  );
}

function assertKnownKind(kind: string): void {
  enforceTrue(
    INGEST_DELTA_KINDS.has(kind),
    apiError(400),
    `unknown kind "${kind}" — expected one of ${[...INGEST_DELTA_KINDS].join(", ")}`,
  );
}

/** Project one delta into the graph. A test report and a doc delta touch different parts of it, so each reports its own counts and leaves the other's at zero. */
async function applyDelta(
  deps: IngestDeltaDeps,
  repo: string,
  body: IngestDeltaBody,
): Promise<{
  projected: number;
  deleted: number;
  test_chunks: number;
  pruned_test_files: number;
  reportOutcome?: SpecTraceOutcome;
}> {
  if (body.kind === "test-report") {
    const counts = await applyTestReportDelta(deps, repo, body);

    return { projected: 0, deleted: 0, ...counts };
  }
  const { projected, deleted } = await applyDocDelta(deps, repo, body);

  return { projected, deleted, test_chunks: 0, pruned_test_files: 0 };
}

/** Projects a default-branch report and prunes its test files that went away, then mirrors both to Utopia. */
async function applyTestReportDelta(
  deps: IngestDeltaDeps,
  repo: string,
  body: IngestDeltaBody,
) {
  const reportOutcome = await ingestReportIfPresent(deps, repo, body.report);
  const gone = await goneTestFiles(deps, repo, body);

  await mirrorReportDelta(deps, repo, { ...body, ...gone });

  if (gone.deleted.length > 0) {
    await deps.pruneTests(repo, gone.deleted);
  }

  return {
    test_chunks: reportOutcome?.testChunks ?? 0,
    pruned_test_files: gone.deleted.length,
    reportOutcome,
  };
}

function ingestReportIfPresent(
  deps: IngestDeltaDeps,
  repo: string,
  report: unknown,
): Promise<SpecTraceOutcome | undefined> {
  return report !== undefined
    ? deps.ingestReport(repo, report)
    : Promise.resolve(undefined);
}

/** What this delta did to the STORED commit, once its chunks have been projected. A partial upload projects its share but must NOT advance the commit — the next chunk still needs the same base — and an unmigrated `ingest_state` is not a failure either, because the graph has already absorbed the delta. Only a commit that moved under us is a conflict. */
async function settleDelta(
  pool: Pool,
  repo: string,
  body: IngestDeltaBody,
): Promise<"pending-chunks" | "unrecorded" | "advanced"> {
  if (!isFinalChunk(body)) {
    return "pending-chunks";
  }
  const advanced = await advanceStoredCommit(pool, deltaCommit(repo, body));

  if (advanced === "unrecorded") {
    return "unrecorded";
  }

  enforceTrue(
    advanced,
    apiError(409, { current: await storedCommit(pool, repo, body.kind) }),
    "the stored commit moved during projection — re-fetch ingest-state and re-diff",
  );

  return "advanced";
}

/** Whether this body completes its upload — an absent envelope is one part of one. */
function isFinalChunk(body: IngestDeltaBody): boolean {
  return (
    body.seq === undefined || body.total === undefined || body.seq >= body.total
  );
}

/** The CAS input this delta carries, named the way the state store reads it. */
function deltaCommit(repo: string, body: IngestDeltaBody): DeltaCommit {
  return {
    repo,
    kind: body.kind,
    commit: body.commit,
    baseCommit: body.base_commit,
  };
}

/** The one-line log and the `spec_trace_ingest` audit row for one report's real graph effect; an audit failure is logged, never failing the ingest the graph has already absorbed. */
async function recordSpecTraceIngest(
  deps: IngestDeltaDeps,
  repo: string,
  commit: string,
  outcome: SpecTraceOutcome,
): Promise<void> {
  const { testChunks, validatedBy, violated, coverageNodes, coversEdges } =
    outcome;

  console.log(
    `spec-trace ingest: repo=${repo} commit=${commit.slice(0, 9)} testChunks=${testChunks} validatedBy=${validatedBy} violated=${violated} coverageNodes=${coverageNodes} coversEdges=${coversEdges}`,
  );
  await writeSpecTraceAudit(deps, repo, commit, outcome);
}

async function writeSpecTraceAudit(
  deps: IngestDeltaDeps,
  repo: string,
  commit: string,
  outcome: SpecTraceOutcome,
): Promise<void> {
  const payload = { commit, ...outcome };

  try {
    await deps.audit({ event_type: "spec_trace_ingest", repo, payload });
  } catch (error) {
    console.error(`spec-trace ingest: audit write failed for ${repo}`, error);
  }
}
