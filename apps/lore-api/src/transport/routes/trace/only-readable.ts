import type { Request, ResponseObject, ResponseToolkit } from "@hapi/hapi";
import type { TraceDocumentReads } from "@re-cinq/lore-shared/project/trace/trace-port.js";
import { graphlessTrace } from "@re-cinq/lore-shared/project/graphless-project.js";
import { getPool } from "@re-cinq/lore-server-core/platform/db.js";
import { readableReposOf } from "../../http/repo-guard.js";

/** Keeps the documents of repositories a person can read; null readable means unscoped. */
export function onlyReadable<T extends { repo: string }>(
  documents: T[],
  readable: readonly string[] | null | undefined,
): T[] {
  if (!readable) {
    return documents;
  }
  const allowed = new Set(readable.map((name) => name.toLowerCase()));

  return documents.filter((doc) => allowed.has(doc.repo.toLowerCase()));
}

/** A global-viewer list under `key`, read through the trace port `LORE_TRACE_BACKEND` selects: empty with no graph configured, 500 on a read error, otherwise only what the person can read. */
export async function serveReadableList<T extends { repo: string }>(
  request: Request,
  h: ResponseToolkit,
  key: string,
  list: (trace: TraceDocumentReads) => Promise<T[]>,
): Promise<ResponseObject> {
  try {
    const trace = graphlessTrace("lore-api", getPool);
    const readable = readableReposOf(request);

    return h.response({ [key]: onlyReadable(await list(trace), readable) });
  } catch (err) {
    return h
      .response({ error: err instanceof Error ? err.message : String(err) })
      .code(500);
  }
}
