import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import type { AuditPort } from "@re-cinq/lore-shared/project/audit/audit-port.js";
import type { IssueEdit } from "@re-cinq/lore-shared/project/lib/github-port.js";
import { z } from "zod";
import { projectFor } from "../../../outbound/project-boot.js";
import { zodResponse } from "../../http/zod-response.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { stationServiceRepoLevel } from "../../http/onboarded-repo-guard.js";
import { auditGithubWrite } from "../../http/github-write-audit.js";
import { zodValidate } from "../../http/zod-validate.js";
import { actingEnv } from "../../http/acting-env.js";
import { OkSchema } from "../../http/ok-schema.js";
import { RepoNumberParams } from "./github-read.js";
import { repoOf, fail } from "./station-helpers.js";

// How the issues station ties a plan's task issues to its story issue: the station holds no GitHub App creds (ADR-031 D6/D7), so both writes come back through here.

const SubIssueBody = z.object({ child: z.number().int().positive() });
const IssueUpdate = z.object({
  title: z.string().min(1).optional(),
  body: z.string().optional(),
  labels: z.array(z.string()).optional(),
  state: z.enum(["open", "closed"]).optional(),
});

export function addSubIssueRoute(): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/issues/{number}/sub-issues",
    options: issueWriteOptions(SubIssueBody, {
      name: "SubIssueAdded",
      description: "The child issue is now a sub-issue of this one",
    }),
    handler: (request, h) => serveAddSubIssue(request, h),
  };
}

// Both writes: write scope, the repo + issue number in the path, a JSON body, `{ ok: true }` back.
function issueWriteOptions(
  payload: z.ZodType,
  doc: { name: string; description: string },
) {
  return zodResponse(
    {
      ...bearerScope("write"),
      ...repoLevel("write"),
      validate: {
        params: zodValidate(RepoNumberParams),
        payload: zodValidate(payload),
      },
    },
    OkSchema,
    doc,
  );
}

async function serveAddSubIssue(
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  try {
    const { number } = request.params as unknown as RepoNumberParams;
    const { child } = request.payload as z.infer<typeof SubIssueBody>;
    const p = await projectFor(
      repoOf(request.params),
      await actingEnv(request),
    );

    await p.issues.addSubIssue(number, child);

    return h.response({ ok: true });
  } catch (err) {
    return fail(h, err);
  }
}

export function updateIssueRoute(audit: AuditPort): ServerRoute {
  const options = issueWriteOptions(IssueUpdate, {
    name: "IssueUpdated",
    description: "The issue's title, body, labels and/or state were rewritten",
  });

  return {
    method: "PATCH",
    path: "/api/repos/{owner}/{repo}/issues/{number}",
    options: { ...options, ...stationServiceRepoLevel("write") },
    handler: (request, h) => serveUpdateIssue(audit, request, h),
  };
}

async function serveUpdateIssue(
  audit: AuditPort,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  try {
    const { number } = request.params as unknown as RepoNumberParams;
    const repo = repoOf(request.params);
    const p = await projectFor(repo, await actingEnv(request));

    await p.issues.update(number, request.payload as IssueEdit);
    await auditGithubWrite(audit, principalOf(request), {
      repo,
      route: "PATCH /api/repos/{owner}/{repo}/issues/{number}",
      target: `issue ${number}`,
    });

    return h.response({ ok: true });
  } catch (err) {
    return fail(h, err);
  }
}
