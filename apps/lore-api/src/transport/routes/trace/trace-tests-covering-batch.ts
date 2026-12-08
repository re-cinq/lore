import type { Request, ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import type { CoveringTest } from "@re-cinq/lore-shared";
import { inOneTraceCall } from "@re-cinq/lore-shared/project/trace/trace-call.js";
import { projectFor } from "../../../outbound/project-boot.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";

// No `branch`: coverage is the default branch's only (ADR-052); one an older `lore-code-trace` still sends is dropped by the parse.
const Body = z.object({
  changes: z
    .array(
      z.object({
        path: z.string().min(1).max(1024),
        ranges: z
          .array(z.tuple([z.number().int().min(1), z.number().int().min(1)]))
          .max(200),
      }),
    )
    .min(1)
    .max(500),
});

const ResponseSchema = z.object({ tests: z.array(z.string()) });

export function coveringTestFiles(results: CoveringTest[][]): string[] {
  return [
    ...new Set(results.flat().map((covering) => covering.testFile)),
  ].sort();
}

export function testsCoveringBatchRoute(): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/trace/tests-covering",
    options: zodResponse(
      {
        ...bearerScope("read"),
        ...repoLevel("read"),
        validate: { payload: zodValidate(Body) },
      },
      ResponseSchema,
      {
        name: "TraceTestsCoveringBatch",
        description: "The test files covering a set of changed files",
        errors: [400],
      },
    ),
    handler: (request) => serveTestsCoveringBatch(request),
  };
}

async function serveTestsCoveringBatch(
  request: Request,
): Promise<z.infer<typeof ResponseSchema>> {
  const { changes } = request.payload as z.infer<typeof Body>;
  const { trace } = await projectFor(
    `${request.params.owner}/${request.params.repo}`,
  );
  const results = await inOneTraceCall(() =>
    Promise.all(
      changes.map((change) =>
        trace.testsCovering({
          file: change.path,
          ...(change.ranges.length ? { ranges: change.ranges } : {}),
        }),
      ),
    ),
  );

  return { tests: coveringTestFiles(results) };
}
