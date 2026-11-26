// Which store answers the trace port's reads: `LORE_TRACE_BACKEND` is `lore` (Dgraph, the default), `utopia`, or `both`, where Dgraph answers and every difference from Utopia is logged.

import { enforceTrue } from "../../../lib/enforce.js";
import {
  KnowledgeBackendSchema,
  type KnowledgeBackend,
} from "../../../domain/knowledge-backend.js";
import type { PgPool } from "../../memory-store.js";
import { utopiaReadsFrom } from "../../utopia/utopia-reads.js";
import { utopiaGraphReadsFrom } from "../../utopia/utopia-graph-reads.js";
import type { UtopiaEnv } from "../../utopia/utopia-client.js";
import { PgMirroredDocRecords } from "./mirrored-docs-pg.js";
import { ComparedTrace, type ReportDifference } from "./trace-compared.js";
import { NoGraphTrace, noUtopiaMessage } from "./trace-none.js";
import { UtopiaTrace, type SpecAtCommit } from "./trace-utopia.js";
import type { TracePort } from "./trace-port.js";
import type { GitHubPort } from "../lib/github-port.js";
import { SpecAtCommitCache } from "./spec-at-commit-cache.js";

export function traceBackendOf(env: NodeJS.ProcessEnv): KnowledgeBackend {
  const named = env.LORE_TRACE_BACKEND;

  if (!named) {
    return "lore";
  }
  const backend = KnowledgeBackendSchema.safeParse(named);

  enforceTrue(
    backend.success,
    Error,
    `LORE_TRACE_BACKEND must be lore, utopia or both, not ${named}`,
  );

  return backend.data;
}

/** The port for a backend over Dgraph's (or the null) port; the Utopia port is built only when the backend asks for it. */
export function selectTrace(
  backend: KnowledgeBackend,
  lore: TracePort,
  utopia: () => TracePort,
  report?: ReportDifference,
): TracePort {
  if (backend === "lore") {
    return lore;
  }

  return backend === "utopia"
    ? utopia()
    : new ComparedTrace(lore, utopia(), { report });
}

/** Whether this deployment can read Utopia at all: a reader and a graph reader need its URL and token. */
export function utopiaReadable(env: UtopiaEnv): boolean {
  return Boolean(utopiaReadsFrom(env) && utopiaGraphReadsFrom(env));
}

/** The Utopia port of this deployment, or a port refusing its reads naming the service when it sets no Utopia URL or token. The specs a test report's anchors were counted in are read from GitHub at the report's commit, through the repo's installation as every GitHub read of the deployment. */
export function utopiaTraceFrom(
  env: NodeJS.ProcessEnv,
  pool: PgPool,
  service: string,
): TracePort {
  const reads = utopiaReadsFrom(env);
  const graph = utopiaGraphReadsFrom(env);

  return reads && graph
    ? new UtopiaTrace(
        new PgMirroredDocRecords(pool),
        reads,
        graph,
        specsFromGitHub(env, pool),
      )
    : new NoGraphTrace(service, noUtopiaMessage(service));
}

/** The specs at full commit SHAs every Utopia port of the process reads through. */
const SPEC_CACHE = new SpecAtCommitCache();

/** Strict reads through one GitHub adapter, built at the first read, and through the process's cache: the adapter is imported lazily, as the project's own is, to keep the lean MCP install free of it. */
function specsFromGitHub(env: NodeJS.ProcessEnv, pool: PgPool): SpecAtCommit {
  let github: Promise<GitHubPort> | undefined;

  return (repo, path, commit) =>
    SPEC_CACHE.read({ repo, path, commit }, async () => {
      github ??= gitHubOf(env, pool);
      const port = await github;

      return port.getFileContentStrict
        ? port.getFileContentStrict(repo, path, commit)
        : Promise.reject(new Error(`${port.name} has no strict read`));
    });
}

async function gitHubOf(
  env: NodeJS.ProcessEnv,
  pool: PgPool,
): Promise<GitHubPort> {
  const [{ PlatformGitHub }, { PgGithubInstallations }] = await Promise.all([
    import("../lib/platform-github.js"),
    import("../github-installations/github-installations-pg.js"),
  ]);

  return new PlatformGitHub(env, new PgGithubInstallations(pool));
}

export interface TraceSelection {
  env: NodeJS.ProcessEnv;
  /** Read only when the backend asks for Utopia. */
  pool: () => PgPool;
  service: string;
}

/** The trace port `LORE_TRACE_BACKEND` selects over Dgraph's (or the null) port. */
export function selectedTrace(
  lore: TracePort,
  { env, pool, service }: TraceSelection,
): TracePort {
  return selectTrace(traceBackendOf(env), lore, () =>
    utopiaTraceFrom(env, pool(), service),
  );
}
