import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { proxyGetApi, withReadCache, textResult } from "../shared/deps.js";
import {
  runQueryTrace,
  type QueryTraceArgs,
} from "@re-cinq/lore-server-core/features/spec-trace/query-trace.js";
import { repoParam, withRepo, type ServerMode } from "../shared/repo-scope.js";

const QUERY_TRACE_INPUT = {
  spec: z
    .string()
    .optional()
    .describe(
      "Spec file path relative to the repo root, e.g. 'specs/auth/spec.md'. Omit when asking a call-graph or tests-covering question instead.",
    ),
  tests_covering: z
    .string()
    .optional()
    .describe(
      "Source file path whose covering tests you want, e.g. 'src/auth/token.ts'. Answers 'which tests exercise this code', the mirror of the spec read.",
    ),
  ranges: z
    .string()
    .optional()
    .describe(
      "Line spans narrowing `tests_covering`, e.g. '10-20,30-40'. Omit for the whole file.",
    ),
  branch: z
    .string()
    .optional()
    .describe(
      "Git branch, e.g. the output of `git branch --show-current`. Reads that branch's overlay — the coverage its own pushes produced — falling back to main for files the branch never touched.",
    ),
  callers_of: z
    .string()
    .optional()
    .describe(
      "Symbol name to walk the call graph INWARD from — what calls it. Names a symbol, not a spec.",
    ),
  callees_of: z
    .string()
    .optional()
    .describe(
      "Symbol name to walk the call graph OUTWARD from — what it calls. Names a symbol, not a spec.",
    ),
  depth: z
    .number()
    .optional()
    .describe(
      "How many call-graph hops to walk for `callers_of`/`callees_of`. Only 1 hop is supported; passing depth > 1 is refused with an error.",
    ),
  statement: z
    .string()
    .optional()
    .describe(
      "1-based ordinal (e.g. '3') or unique text substring to narrow to a single statement. Omit for whole-spec summary.",
    ),
};

/** What a call naming the retired `failures_touching` gets back, so a prompt that still asks for it reads why and goes on. */
export const FAILURES_TOUCHING_RETIRED =
  "lore-query-trace no longer answers `failures_touching`: Lore keeps no failure history, so there is nothing to look up. Continue from the current CI output: read the failing job's log and the files it names.";

export function registerQueryTraceTool(server: McpServer, mode: ServerMode) {
  server.registerTool(
    "lore-query-trace",
    {
      description: `READ side of spec-traceability: returns per-statement coverage for a spec — which tests validate each statement and which are violated. Read-only; executes and builds nothing. The graph is (re)projected by CI — specs/adrs on push, tests via lore-tests.yml — not by an MCP tool. Instead: to enumerate or run tests locally use lore_list_tests / lore_run_test.`,
      // Loose, so an argument the schema does not name, such as the retired `failures_touching`, reaches the handler instead of being dropped.
      inputSchema: z.looseObject({
        ...QUERY_TRACE_INPUT,
        repo: repoParam(mode),
      }),
    },
    async (args) =>
      "failures_touching" in args
        ? textResult(FAILURES_TOUCHING_RETIRED)
        : withRepo(args, mode, queryTrace),
  );
}

/** Reads one spec's coverage, the call graph around a symbol, or the tests covering a source span. */
async function queryTrace(args: QueryTraceArgs & { repo: string }) {
  return textResult(
    await runQueryTrace(args, {
      proxyGet: traceGet(args),
      detectRepo: () => args.repo,
    }),
  );
}

function traceGet(args: QueryTraceArgs & { repo: string }) {
  return isLiveRead(args) ? proxyGetApi : cachedTraceGet(args.repo);
}

// A spec read is stable between CI reprojections; an overlay changes under the caller mid-run, so that read goes uncached.

function isLiveRead(args: QueryTraceArgs): boolean {
  return Boolean(args.tests_covering);
}

/** Cached for 10 minutes and keyed on the PATH alone, deliberately: the graph is reprojected by CI on push, so within a working session the same spec gives the same answer. */
function cachedTraceGet(repo: string) {
  return (path: string) =>
    withReadCache(
      {
        tool: "lore-query-trace",
        args: { path },
        repo,
        ttlSeconds: 600,
      },
      () => proxyGetApi(path),
      { label: false },
    );
}
