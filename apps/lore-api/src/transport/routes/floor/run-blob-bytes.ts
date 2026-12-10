// GET /api/assembly-runs/{id}/blobs/{hash}/bytes — a blob the run references, whole, as base64 in JSON.
import type { Request, ResponseToolkit, ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  floorClient,
  floorConfigured,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import {
  runBlobBytes,
  type RunBlobBytes,
} from "../../../work/floor/floor-run-blob.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { onboardedRunLevel } from "../../http/run-repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { BLOB_HASH } from "./run-blob.js";

const RunBlobBytesSchema = z.object({
  hash: z.string(),
  mime: z.string(),
  size: z.number().int(),
  base64: z.string(),
});

export type RunBlobBytesOf = (
  runId: string,
  hash: string,
) => Promise<RunBlobBytes | "too_large" | null>;

/** The floor's blob bytes, when a floor is configured; a deployment without one has no blobs to read. */
export const floorRunBlobBytes: RunBlobBytesOf = (runId, hash) =>
  floorConfigured()
    ? runBlobBytes(floorClient(), runId, hash)
    : Promise.resolve(null);

export function runBlobBytesRoute(bytesOf: RunBlobBytesOf): ServerRoute {
  return {
    method: "GET",
    path: "/api/assembly-runs/{id}/blobs/{hash}/bytes",
    options: zodResponse(
      { ...bearerScope("read"), ...onboardedRunLevel("read") },
      RunBlobBytesSchema,
      {
        name: "RunBlobBytes",
        description:
          "A blob the external floor keeps, readable only through a run that references it, whole as base64; 400 for a malformed hash, 404 for a run or blob it does not reference, 413 for a blob over 8 MiB",
        errors: [400, 404, 413],
      },
    ),
    handler: (request: Request, h: ResponseToolkit) =>
      serveRunBlobBytes(bytesOf, request, h),
  };
}

async function serveRunBlobBytes(
  bytesOf: RunBlobBytesOf,
  request: Request,
  h: ResponseToolkit,
) {
  const hash = request.params.hash as string;

  enforceTrue(BLOB_HASH.test(hash), apiError(400), "malformed blob hash");
  const blob = await bytesOf(request.params.id as string, hash);

  enforceTrue(blob !== null, apiError(404), "blob not found for this run");
  enforceTrue(blob !== "too_large", apiError(413), "blob is too large");

  return h.response(blob);
}
