import { zodResponse } from "../../http/zod-response.js";
import { errorMessage } from "@re-cinq/lore-shared";
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  RouteOptionsValidate,
  ServerRoute,
} from "@hapi/hapi";
import { resolveChunkSchemaForRepo } from "@re-cinq/lore-shared/project/chunks/chunk-schema.js";
import {
  ContextBackendSchema,
  storeOf,
} from "@re-cinq/lore-shared/knowledge-backend.js";
import {
  assemblyScope,
  templateAssembly,
} from "../../../work/context/template-assembly.js";
import {
  builtOrAssembled,
  WIRE_BUILDER_STATES,
  wireBuilderState,
} from "../../../work/context/built-or-assembled.js";
import {
  AssembledSectionSchema,
  AssemblyTraceSchema,
} from "@re-cinq/lore-shared/project/knowledge/context-assembly-wire.js";
import { contextBuilderFor } from "../../../work/context/context-builder-deps.js";
import { reportBuilt, reportingAssembly } from "./assembly-report.js";
import { z } from "zod";
import { ContextTemplateSchema } from "@re-cinq/lore-shared/context-template.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { mirrorWritable } from "../../http/repo-alias.js";
import { readableReposOf, repoLevel } from "../../http/repo-guard.js";
import { zodValidate } from "../../http/zod-validate.js";
import { repoFullName, boolFlag } from "../common-schemas.js";

// max_tokens defaults to 8000; template/agent_id/cross_repo follow documented behavior.
const ContextQuery = z.object({
  repo: repoFullName.optional(),
  query: z.string().optional(),
  template: ContextTemplateSchema.default("default"),
  debug: boolFlag,
  // .max(128000) keeps unbounded chunks from re-opening on agent CR size limit.
  max_tokens: z.coerce // eslint-disable-line re-lint/max-member-chain -- pipeline over a value already in hand
    .number()
    .int()
    .positive()
    .max(128000)
    .catch(8000)
    .default(8000),
  agent_id: z.string().optional(),
  cross_repo: boolFlag,
  // Unset → the repo's settings.context_backend, then the install's default ("utopia" with a Utopia reader, else "lore"); an unknown store is a 400, never a silent Lore read. Only lore-v2 runs the context builder.
  backend: ContextBackendSchema.optional(),
});

type ContextQuery = z.infer<typeof ContextQuery>;
type ScopedQuery = ContextQuery & {
  readableRepos: string[] | null;
  confined: boolean;
};

const SEPARATOR = "\n\n---\n\n";
// The same chars-per-token heuristic the assembly engine's truncateText uses.
const CHARS_PER_TOKEN = 4;

/** Assembled context: text for agents, its sections, the trace on `debug` only, and whether the context builder wrote it (`off` and `failed` mean the template assembly did). */
const AssembledContextSchema = z.object({
  text: z.string().nullable(),
  sections: z.array(AssembledSectionSchema).optional(),
  template: z.string().optional(),
  trace: AssemblyTraceSchema.optional(),
  builder: z.enum(WIRE_BUILDER_STATES),
});

/** `GET /api/context` with the query in the URL, and `POST /api/context` with the same fields as a JSON body, for a query too long for a URL: a station briefing a loop run sends the whole ticket. */
export function contextRoutes(getPool: () => Pool | null): ServerRoute[] {
  return [
    contextRoute(getPool, "GET", "query", { query: zodValidate(ContextQuery) }),
    contextRoute(getPool, "POST", "payload", {
      payload: zodValidate(ContextQuery),
    }),
  ];
}

function contextRoute(
  getPool: () => Pool | null,
  method: "GET" | "POST",
  repoFrom: "query" | "payload",
  validate: RouteOptionsValidate,
): ServerRoute {
  return {
    method,
    path: "/api/context",
    options: contextOptions(repoFrom, validate),
    handler: (request, h) => serveContext(getPool, request, h),
  };
}

function contextOptions(
  repoFrom: "query" | "payload",
  validate: RouteOptionsValidate,
) {
  const declared = repoLevel("read", { from: repoFrom, name: "repo" });

  return zodResponse(
    {
      ...bearerScope("read"),
      ...(repoFrom === "payload" ? mirrorWritable(declared) : declared),
      validate,
    },
    AssembledContextSchema,
    { name: "AssembledContext", description: "The assembled context block" },
  );
}

async function serveContext(
  getPool: () => Pool | null,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const pool = getPool();
  const q = queryOf(request);

  try {
    // Without a query there is nothing to assemble AGAINST — the repo's stored context is returned as-is.
    if (!(q.query && pool)) {
      return h.response({
        text: await joinedTextOrNull(pool, q.repo, q.max_tokens),
        builder: "off",
      });
    }

    return h.response(await assembledResponse(pool, scopedQuery(request, q)));
  } catch (err) {
    return h.response({ error: errorMessage(err) }).code(500);
  }
}

function queryOf(request: Request): ContextQuery {
  return (request.method === "post"
    ? request.payload
    : request.query) as unknown as ContextQuery;
}

/** A query that names no repository reads only the ones the person can read. A visit token stays on its run's repository whatever the query names, and never reads across repositories (FR-089). */
function scopedQuery(request: Request, q: ContextQuery): ScopedQuery {
  if (principalOf(request).gateway) {
    return {
      ...q,
      cross_repo: false,
      readableRepos: readableReposOf(request),
      confined: true,
    };
  }

  return {
    ...q,
    readableRepos: q.repo ? null : readableReposOf(request),
    confined: false,
  };
}

/** No-query path: repo chunks within budget, or null when repo/pool is missing. */
async function joinedTextOrNull(
  pool: Pool | null,
  repo: string | undefined,
  maxTokens: number,
): Promise<string | null> {
  return repo && pool
    ? await joinedDocChunksWithinBudget(pool, repo, maxTokens)
    : null;
}

/** Joins doc/adr/spec chunks until budget exceeded; prevents ~3MB overflow on Agent CR size (#1761). */
async function joinedDocChunksWithinBudget(
  pool: Pool,
  repo: string,
  maxTokens: number,
): Promise<string | null> {
  const schema = await resolveChunkSchemaForRepo(pool, repo);
  const { rows } = await pool.query<{ content: string }>(
    `SELECT content, content_type, file_path FROM ${schema}.chunks
     WHERE repo = $1 AND content_type IN ('doc', 'adr', 'spec')
     ORDER BY content_type, ingested_at DESC`,
    [repo],
  );

  return joinWithinBudget(
    rows.map((r) => r.content),
    maxTokens * CHARS_PER_TOKEN,
  );
}

/** Takes chunk contents in order until the next one would not fit; the first is always kept, so a single oversized chunk is still served rather than dropped to nothing. */
function joinWithinBudget(contents: string[], maxChars: number): string | null {
  const parts: string[] = [];
  let used = 0;

  for (const content of contents) {
    const cost = content.length + (parts.length > 0 ? SEPARATOR.length : 0);

    if (parts.length > 0 && used + cost > maxChars) {
      break;
    }
    parts.push(content);
    used += cost;
  }

  return parts.length > 0 ? parts.join(SEPARATOR) : null;
}

/** The block for a query: the context builder's when the request names backend lore-v2 and a model is named for it, else the template assembly (#4090). `text` is nulled when empty rather than served as an empty string: a caller distinguishes "assembled nothing" from "assembled blank", and only the first is worth telling an agent about. */
async function assembledResponse(pool: Pool, q: ScopedQuery) {
  const query = q.query as string;
  const startedAt = Date.now();
  const result = await builtOrAssembled(
    q.backend === "lore-v2"
      ? await contextBuilderFor(pool, builderRequest(q, query))
      : null,
    () => reportedTemplateAssembly(pool, query, q),
  );

  reportBuilder(q, result, startedAt);

  return {
    text: result.text || null,
    sections: result.sections,
    template: result.template,
    trace: q.debug ? result.trace : undefined,
    builder: wireBuilderState(result.builder),
  };
}

/** The builder's state line, and the assembled report of a block it wrote. */
function reportBuilder(
  q: ContextQuery,
  result: { builder: string; text: string },
  startedAt: number,
) {
  logBuilderState(q, result.builder);

  if (result.builder !== "on") {
    return;
  }
  reportBuilt(
    {
      backend: "lore-v2",
      repo: q.repo || undefined,
      template: q.template,
      query: q.query as string,
    },
    result.text,
    Date.now() - startedAt,
  );
}

function builderRequest(q: ContextQuery, query: string) {
  return {
    repo: q.repo ?? "",
    query,
    maxTokens: q.max_tokens,
    agentId: q.agent_id,
    crossRepoRequested: q.cross_repo,
  };
}

/** The template assembly, reported on the `[context] assembled` line. */
async function reportedTemplateAssembly(
  pool: Pool,
  query: string,
  q: ScopedQuery,
) {
  const repo = q.repo || undefined;
  const scope = await assemblyScope(pool, repo, storeOf(q.backend));

  return reportingAssembly(
    { backend: scope.backend, repo, template: q.template, query },
    () =>
      templateAssembly(pool, query, {
        ...scope,
        ...assemblyArguments(q),
        repo,
      }),
  );
}

function assemblyArguments(q: ScopedQuery) {
  return {
    template: q.template,
    maxTokens: q.max_tokens,
    agentId: q.agent_id,
    crossRepoRequested: q.cross_repo,
    readableRepos: q.readableRepos,
    confined: q.confined,
  };
}

/** Nothing to say when the builder is off: the template assembly's own line already reports the call. */
function logBuilderState(q: ContextQuery, builder: string): void {
  if (builder === "off") {
    return;
  }
  console.log(
    `[context] builder=${builder} repo=${q.repo ?? "-"} query=${JSON.stringify(q.query)}`,
  );
}
