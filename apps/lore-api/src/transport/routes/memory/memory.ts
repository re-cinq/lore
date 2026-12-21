import { zodResponse } from "../../http/zod-response.js";
import { errorMessage, redactSecrets } from "@re-cinq/lore-shared";
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import { getQueryEmbedding } from "@re-cinq/lore-server-core/platform/db.js";
import {
  isMemoryDbAvailable,
  writeMemory,
  readMemory,
  deleteMemory,
  listMemories,
} from "@re-cinq/lore-server-core/features/memory/memory.js";
import {
  writeMemoryFile,
  readMemoryFile,
  deleteMemoryFile,
  listMemoriesFile,
} from "@re-cinq/lore-server-core/features/memory/memory-file.js";
import { readableLower } from "./readable-lower.js";
import { searchAction } from "./memory-search-action.js";
import type { KnowledgeLayer } from "@re-cinq/lore-shared/project/knowledge/knowledge-port.js";
import { knowledgeLayerFor } from "../../../work/knowledge/knowledge-layer.js";
import { KnowledgeBackendSchema } from "@re-cinq/lore-shared/knowledge-backend.js";
import {
  scheduleFactExtraction,
  scheduleMemoryMirror,
} from "./write-effects.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { peopleGatewayMayAskMemory } from "@re-cinq/lore-shared/http/people-gateway-routes.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { mirrorWritable } from "../../http/repo-alias.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodValidate } from "../../http/zod-validate.js";
import { MAX_PAGE_LIMIT } from "../common-schemas.js";
import { wireSchema } from "@re-cinq/lore-shared/lib/wire-schema.js";
import {
  MemoryEntrySchema,
  MEMORY_ENTRY_COLUMNS,
} from "@re-cinq/lore-shared/models/memory-entry.js";

const version = z.union([z.string(), z.number()]).optional();
// Non-coerced (unlike common-schemas' clampedLimit/offsetParam) — a stringy limit/offset in this JSON body is malformed.
const listLimit = z
  .number()
  .int()
  .positive()
  .transform((n) => Math.min(n, MAX_PAGE_LIMIT))
  .default(50);
const listOffset = z.number().int().min(0).default(0);
const MemoryBody = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("write"),
    key: z.string(),
    value: z.string(),
    agent_id: z.string().optional(),
    ttl: z.number().optional(),
    repo: z.string().optional(),
    extract_facts: z.boolean().default(false), // eslint-disable-line re-lint/no-flag-params -- a zod default VALUE, not a flag argument
  }),
  z.object({
    action: z.literal("read"),
    key: z.string(),
    agent_id: z.string().optional(),
    version,
  }),
  z.object({
    action: z.literal("search"),
    query: z.string(),
    agent_id: z.string().optional(),
    /** The repo whose Utopia base is searched beside the org's, and whose `settings.context_backend` applies when no backend is named. */
    repo: z.string().optional(),
    /** Who is asking. Narrows nothing — it only attributes the search in the audit trail. */
    actor_id: z.string().optional(),
    pool_name: z.string().optional(),
    limit: z.number().optional(),
    // Carried from lore_search_memory, which has no pool of its own to honor them with (ADR-032).
    include_invalidated: z.boolean().default(false), // eslint-disable-line re-lint/no-flag-params -- a zod default VALUE, not a flag argument
    graph_augment: z.boolean().default(false), // eslint-disable-line re-lint/no-flag-params -- a zod default VALUE, not a flag argument
    // Unset lets the repo's settings.context_backend choose before the install's default (resolveBackend): Utopia where it is configured, else Lore's store.
    backend: KnowledgeBackendSchema.optional(),
  }),
  z.object({
    action: z.literal("delete"),
    key: z.string(),
    agent_id: z.string().optional(),
  }),
  z.object({
    action: z.literal("list"),
    agent_id: z.string().optional(),
    repo: z.string().optional(),
    limit: listLimit,
    offset: listOffset,
  }),
]);

type MemoryBody = z.infer<typeof MemoryBody>;
export type MemorySearchBody = Extract<MemoryBody, { action: "search" }>;

const MemoryVersionSchema = z.object({
  version: z.number(),
  value: z.string(),
  created_at: z.string(),
});

// Pool path's projection: `created_at` restated as the wire STRING (model types it as a pre-serialization `Date`).
const MemoryListEntrySchema = wireSchema(
  MemoryEntrySchema.pick({
    key: true,
    agentId: true,
    repo: true,
    version: true,
    ttlSeconds: true,
  }),
  MEMORY_ENTRY_COLUMNS,
).extend({
  created_at: z.string(),
  has_facts: z.boolean(),
});

const MemorySearchHitSchema = z.object({
  key: z.string(),
  value: z.string(),
  score: z.number(),
  agent_id: z.string(),
  source: z.enum(["memory", "fact", "episode", "graph"]),
  id: z.string().optional(),
  confidence: z.string().optional(),
  backend: z.enum(["lore", "utopia"]).optional(),
});

// One POST multiplexes write/read/search/delete/list as a named union (not split into 5 routes: the action rides in the BODY); memory-contract.test.ts is what actually holds it to that shape since zodResponse doesn't validate at runtime.
export const MemoryOperationSchema = z.union([
  /** write — the row it landed, from the pool or the file fallback alike. */
  z.object({
    key: z.string(),
    version: z.number(),
    agent_id: z.string(),
    created_at: z.string(),
  }),
  /** read — latest or one named version; null when nothing readable; always carries the key. */
  z
    .object({
      key: z.string(),
      value: z.string(),
      version: z.number(),
      created_at: z.string(),
    })
    .nullable(),
  /** read, `version: "all"` — every version, newest first. */
  z.array(MemoryVersionSchema),
  /** search — hits across memories/facts/episodes/graph; file fallback searches memories only. */
  z.array(MemorySearchHitSchema),
  /** search with backend utopia or both — Lore's hits (none for utopia) and a note for each store that could not answer. */
  z.object({
    results: z.array(MemorySearchHitSchema),
    notes: z.array(z.string()),
  }),
  /** delete — soft-delete acknowledgement. */
  z.object({ key: z.string(), deleted: z.boolean() }),
  /** list — a page, with the window the caller asked for echoed back. */
  z.object({
    memories: z.array(MemoryListEntrySchema),
    total: z.number(),
    limit: z.number(),
    offset: z.number(),
  }),
]);

/** The knowledge layer a search reads beside Lore's store, found per request: the deployment's, unless a test hands its own. */
type KnowledgeOf = (pool: Pool | null) => KnowledgeLayer | null;

export function memoryRoute(
  getPool: () => Pool | null,
  knowledgeOf: KnowledgeOf = knowledgeLayerFor,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/memory",
    options: memoryRouteOptions(),
    handler: (request, h) =>
      serveMemoryAction(getPool, knowledgeOf, request, h),
  };
}

function memoryRouteOptions() {
  return zodResponse(
    {
      ...bearerScope("write"),
      ...mirrorWritable(repoLevel("write", { from: "payload", name: "repo" })),
      validate: { payload: zodValidate(MemoryBody) },
    },
    MemoryOperationSchema,
    {
      name: "MemoryOperationResult",
      description: "The result of the requested memory action",
      errors: [400, 404],
    },
  );
}

/** The memory verbs behind one POST: read, write, search, delete and list share a route because the MCP adapter proxies them as one action field. */
async function serveMemoryAction(
  getPool: () => Pool | null,
  knowledgeOf: KnowledgeOf,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const pool = getPool();
  const body = redactedBody(request.payload as MemoryBody);

  readOnlyThroughPeopleGateway(request, body);

  try {
    const result =
      body.action === "search"
        ? await searchAction(pool, body, knowledgeOf, readableLower(request))
        : await memoryActionResult(pool, body);

    return h.response(result);
  } catch (err) {
    return h.response({ error: errorMessage(err) }).code(500);
  }
}

/** A person's people-gateway token reads memories and changes none (specs/mcp-gateway-sign-in FR-057). */
function readOnlyThroughPeopleGateway(request: Request, body: MemoryBody) {
  if (
    principalOf(request).peopleGateway &&
    !peopleGatewayMayAskMemory(body.action)
  ) {
    throw apiError(403)("a person's gateway token may only read memories");
  }
}

function redactedBody(body: MemoryBody): MemoryBody {
  return body.action === "write"
    ? { ...body, value: redactSecrets(body.value) }
    : body;
}

/** Dispatches a stored-memory `action` verb to its handler. */
async function memoryActionResult(
  pool: Pool | null,
  body: Exclude<MemoryBody, { action: "search" }>,
): Promise<object> {
  if (body.action === "write") {
    return writeAction(pool, body);
  }

  if (body.action === "read") {
    return readAction(body);
  }

  if (body.action === "delete") {
    return deleteAction(pool, body);
  }

  return listAction(body);
}

type MemoryWriteBody = Extract<MemoryBody, { action: "write" }>;

/** Embeds the value up front; a search embeds its query once its backend is known. */
async function writeAction(
  pool: Pool | null,
  body: MemoryWriteBody,
): Promise<object> {
  const embedding = await getQueryEmbedding(body.value);
  const written = isMemoryDbAvailable()
    ? await writeMemory({
        key: body.key,
        value: body.value,
        agentId: body.agent_id,
        ttl: body.ttl,
        embedding: embedding || undefined,
        repo: body.repo,
      })
    : writeMemoryFile(body.key, body.value, body.agent_id, body.ttl);

  scheduleFactExtraction(pool, body);
  scheduleMemoryMirror(pool, body);

  return written;
}

async function readAction(
  body: Extract<MemoryBody, { action: "read" }>,
): Promise<object> {
  const version = requestedVersion(body.version);

  return (
    isMemoryDbAvailable()
      ? await readMemory(body.key, body.agent_id, version)
      : readMemoryFile(body.key, body.agent_id, version)
  ) as object;
}

/** `all` asks for the whole history; anything else names one version; absent means the latest. */
function requestedVersion(
  version: string | number | undefined,
): "all" | number | undefined {
  if (version === "all") {
    return "all";
  }

  return version ? Number(version) : undefined;
}

async function deleteAction(
  pool: Pool | null,
  body: Extract<MemoryBody, { action: "delete" }>,
): Promise<object> {
  const deleted = isMemoryDbAvailable()
    ? await deleteMemory(body.key, body.agent_id)
    : deleteMemoryFile(body.key, body.agent_id);

  scheduleMemoryMirror(pool, body);

  return deleted;
}

async function listAction(
  body: Extract<MemoryBody, { action: "list" }>,
): Promise<object> {
  const result = isMemoryDbAvailable()
    ? await listMemories(body.agent_id, body.limit, body.offset, body.repo)
    : listMemoriesFile(body.agent_id, body.limit, body.offset);

  return { ...result, limit: body.limit, offset: body.offset };
}
