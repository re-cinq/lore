// Project composition for a service that holds no Dgraph client: the graph is optional, so an unset LORE_DGRAPH_HTTP composes a stub naming the service if a port unexpectedly reaches for it, and a trace port whose caller reads answer empty. `LORE_TRACE_BACKEND` chooses who answers the document and listing reads.

import { createDgraphClient } from "../dgraph-client.js";
import { createProject } from "./lib/project-factory.js";
import { NoGraphTrace, noGraphMessage } from "./trace/trace-none.js";
import { DgraphTrace } from "./trace/trace-dgraph.js";
import { selectedTrace, traceBackendOf } from "./trace/trace-select.js";
import type { TracePort } from "./trace/trace-port.js";
import type { ProjectProviders } from "./lib/providers.js";
import type { Project } from "./lib/project.js";
import type { DgraphClientPort, PgPool } from "../memory-store.js";

export interface GraphlessDeps {
  pool: PgPool;
  /** Names the service in the throw a graph read would hit, e.g. `stations`. */
  service: string;
  providers: ProjectProviders;
  /** Overrides the process environment the GitHub adapter reads, e.g. to act as a person. */
  env?: NodeJS.ProcessEnv;
}

export function createGraphlessProject(
  repo: string,
  { pool, service, providers, env }: GraphlessDeps,
): Promise<Project> {
  const dgraph = createDgraphClient(process.env);
  const trace = providers.trace ?? graphlessTrace(service, () => pool, dgraph);

  return createProject(repo, pool, dgraph ?? refusingGraph(service), {
    providers: { ...providers, trace },
    env,
  });
}

/** The graph client of a deployment with none: any port that reaches for it is refused naming the service. */
function refusingGraph(service: string): DgraphClientPort {
  return {
    newTxn() {
      throw new Error(noGraphMessage(service));
    },
  };
}

/** The trace port context assembly reads its coupling section through, the one the trace routes use: none under `lore` on a deployment with no Dgraph, so the section answers disabled, and under `utopia` or `both` the port `LORE_TRACE_BACKEND` selects, with or without Dgraph. */
export function contextTrace(
  service: string,
  pool: () => PgPool,
): TracePort | null {
  const dgraph = createDgraphClient(process.env);
  const lore = traceBackendOf(process.env) === "lore";

  return !dgraph && lore ? null : graphlessTrace(service, pool, dgraph);
}

/** Dgraph's trace port, or the null one naming the service, under the backend the process environment selects; the pool is read only when that backend is Utopia's. */
export function graphlessTrace(
  service: string,
  pool: () => PgPool,
  dgraph = createDgraphClient(process.env),
): TracePort {
  const lore = dgraph ? new DgraphTrace(dgraph) : new NoGraphTrace(service);

  return selectedTrace(lore, { env: process.env, pool, service });
}
