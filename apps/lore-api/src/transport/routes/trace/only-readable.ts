import type { Request, ResponseObject, ResponseToolkit } from "@hapi/hapi";
import { createDgraphClient } from "@re-cinq/lore-shared";
import { readableReposOf } from "../../http/repo-guard.js";

type Dgraph = NonNullable<ReturnType<typeof createDgraphClient>>;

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

/** A global-viewer list under `key`: empty with no graph configured, 500 on a graph error, otherwise only what the person can read. */
export async function serveReadableList<T extends { repo: string }>(
  request: Request,
  h: ResponseToolkit,
  key: string,
  list: (dgraph: Dgraph) => Promise<T[]>,
): Promise<ResponseObject> {
  const dgraph = createDgraphClient(process.env);

  if (!dgraph) {
    return h.response({ [key]: [] });
  }

  try {
    const readable = readableReposOf(request);

    return h.response({ [key]: onlyReadable(await list(dgraph), readable) });
  } catch (err) {
    return h
      .response({ error: err instanceof Error ? err.message : String(err) })
      .code(500);
  }
}
