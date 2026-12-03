import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import { floorConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
import { floorRunReader } from "../../../work/floor/floor-backed-runs.js";
import {
  capSections,
  isOpenRunStatus,
  type SectionLimits,
} from "@re-cinq/lore-shared/loops/loop-sections.js";
import { loopRowFields, loopSectionsSchema } from "../loops/loop-sections.js";
import { loopReadOptions, RepoParams } from "../loops/loop-read-route.js";
import {
  githubFailureResponse,
  onboardedProject,
} from "../repos/github-read.js";
import {
  TRIAGE_LINE,
  type TriageRow,
  type TriageRun,
} from "@re-cinq/lore-shared/loops/sections/issue-triage-sections.js";

/** The repo's open issue-triage runs, each with the issue it was started for and its stages. */
export type OpenTriageRuns = (repo: string) => Promise<TriageRun[]>;

/** How many of the line's newest runs are read for the open ones: the sweep runs three at a time per repo. */
const RUNS_READ = 50;

/** Read through the reader the run list uses, so each run carries its mini pipeline; a floor that cannot answer leaves every row without a run rather than failing the list. */
export const openTriageRuns: OpenTriageRuns = async (repo) => {
  if (!floorConfigured()) {
    return [];
  }

  const reader = floorRunReader();
  const { runs } = await reader
    .page({ repo, line: TRIAGE_LINE, limit: RUNS_READ })
    .catch(() => ({ runs: [] }));

  return runs
    .filter(({ run }) => isOpenRunStatus(run.status))
    .map(({ run, pipeline }) => ({
      id: run.id,
      issueNumber: issueNumberOf(run.args),
      pipeline,
    }));
};

function issueNumberOf(args: Record<string, unknown>): string | undefined {
  const value = args.issue_number;

  return value === undefined ? undefined : String(value);
}

const TriageRowSchema = z.object({
  issue_number: z.number(),
  issue_url: z.string().nullable(),
  ...loopRowFields,
}) satisfies z.ZodType<TriageRow>;

/** The wire shape of the shared `IssueTriage` sections, which say what each section holds. */
export const IssueTriageSchema = loopSectionsSchema(TriageRowSchema);

const TRIAGE_OPTIONS = loopReadOptions({
  schema: IssueTriageSchema,
  name: "IssueTriage",
  description:
    "Issue triage in the shared loop sections: issues a run is working, waiting, parked on a person, and done",
});

export function triageRoute(
  runsOf: OpenTriageRuns = openTriageRuns,
): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/{owner}/{repo}/triage",
    options: TRIAGE_OPTIONS,
    handler: (request, h) => serveTriage(runsOf, request, h),
  };
}

/** Triage answers its own failures, naming the triage issues rather than pull requests when GitHub has no such repository. */
async function serveTriage(
  runsOf: OpenTriageRuns,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const { owner, repo } = request.params as z.infer<typeof RepoParams>;
  const fullName = `${owner}/${repo}`;

  try {
    const project = await onboardedProject(fullName);
    const sections = await project.loops.sections("triage", {
      openRuns: () => runsOf(fullName),
      issues: project.issues,
    });

    return h.response(capSections(sections, request.query as SectionLimits));
  } catch (err) {
    return githubFailureResponse(err, h, "triage issues");
  }
}
