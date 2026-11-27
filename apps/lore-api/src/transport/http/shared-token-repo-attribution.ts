// FR-326: a use of the shared token that names a repository, in its path, query or payload, is stamped with that repository's GitHub numeric id once the request is read.

import type { Request, ResponseToolkit, Server } from "@hapi/hapi";
import type { Pool } from "pg";
import { principalOf } from "./bearer-scope.js";
import { repoAt, repoLocationOf } from "./repo-guard.js";
import { repoDeclarationOf } from "./repo-declaration.js";
import { attributeSharedTokenUse } from "./shared-token-use.js";

export function registerSharedTokenRepoAttribution(
  server: Server,
  getPool: () => Pool | null,
): void {
  server.ext("onPreHandler", async (request: Request, h: ResponseToolkit) => {
    await recordRequestRepo(getPool(), request);

    return h.continue;
  });
}

async function recordRequestRepo(
  pool: Pool | null,
  request: Request,
): Promise<void> {
  const target = pool ? attributionTarget(request) : null;

  if (!pool || !target) {
    return;
  }

  try {
    await attributeSharedTokenUse(pool, target.useId, target.repo);
  } catch {
    // The use is already recorded; only its repository id stays null.
  }
}

function attributionTarget(
  request: Request,
): { useId: number; repo: string } | null {
  const useId = sharedTokenUseOf(request);
  const repo = useId ? namedRepo(request) : null;

  return useId && repo ? { useId, repo } : null;
}

function sharedTokenUseOf(request: Request): number | null {
  return request.auth.isAuthenticated
    ? (principalOf(request).sharedTokenUseId ?? null)
    : null;
}

function namedRepo(request: Request): string | null {
  const location = repoDeclarationOf(request) ? repoLocationOf(request) : null;

  return location ? repoAt(request, location) : null;
}
