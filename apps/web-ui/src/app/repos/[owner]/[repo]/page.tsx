export const dynamic = "force-dynamic";
import { getRepoChunkSummary } from "@/lib/api/chunks";
import {
  enrollmentFromRepo,
  isoTimestamp,
  overviewSettings,
} from "@/lib/repo-overview";
import { getRepo, getWorkflowUpdateStatus } from "@/lib/api/repos";
import {
  getRepoActivityCounts,
  getRepoEvents,
  getRepoSessions,
} from "@/lib/api/activity";
import { getRepoTasks } from "@/lib/api/tasks";
import { getReadme, checkRepoFiles, getRepoFileContent } from "@/lib/github";
import { repoAccess } from "@/lib/api/auth";
import { LORE_INGEST_WORKFLOW_PATH } from "@/lib/ingest-workflow";
import { workflowUpdateOffered } from "@/lib/workflow-update-offer";
import { readWorkflowUpdateStatus } from "@/lib/workflow-update-status";
import { getWebhookStatus } from "@/lib/webhook-api";
import { computeEnrollmentChecks } from "@/lib/enrollment";
import { reonboard, setupWebhook, updateWorkflows } from "./actions";
import RepoOverviewView, { type RecentTask } from "./RepoOverviewView";
import { type RepoEvent } from "./events/pagination";

interface RepoOverviewProps {
  params: Promise<{ owner: string; repo: string }>;
}

export default async function RepoOverview(props: RepoOverviewProps) {
  const { owner, repo: repoName } = await props.params;
  const fullName = `${owner}/${repoName}`;

  const { offered, ...page } = await loadRepoOverview(fullName);

  return (
    <RepoOverviewView
      owner={owner}
      repo={repoName}
      {...page}
      reonboardAction={reonboard.bind(null, fullName)}
      setupWebhookAction={setupWebhook.bind(null, fullName)}
      updateWorkflowsAction={
        offered ? updateWorkflows.bind(null, fullName) : undefined
      }
    />
  );
}

type OverviewPanels = Awaited<ReturnType<typeof fetchOverviewPanels>>;

/** Everything the overview renders, fetched fail-soft. A failed call costs its own panel, never the page. */
async function loadRepoOverview(fullName: string) {
  const panels = await fetchOverviewPanels(fullName);
  const chunkSummary = await getRepoChunkSummary(fullName).then((r) =>
    r.status === "ok" ? r.data : { count: 0, convention_files: [] },
  );
  const settings = overviewSettings(panels.repoInfo?.settings);

  return {
    ...(await workflowUpdateFor(fullName, panels.repoInfo)),
    readme: panels.readme,
    enrollmentChecks: buildEnrollmentChecks(panels, chunkSummary),
    trustLevel: settings.trustLevel,
    tasksWeek: panels.activityCounts.tasks ?? 0,
    chunkCount: chunkSummary.count,
    conventionFiles: chunkSummary.convention_files,
    recentTasks: panels.recentTasks as unknown as RecentTask[],
    latestEvents: panels.latestEvents,
  };
}

/** Whether the workflow update is offered here, and where it stands (#4340): the status is lore-api's to answer a person with write, so it is asked only where the update is offered. */
async function workflowUpdateFor(
  fullName: string,
  repoInfo: OverviewPanels["repoInfo"],
) {
  const offered = await workflowUpdateOfferedFor(fullName, repoInfo);

  return {
    offered,
    workflowUpdateStatus: offered
      ? await readWorkflowUpdateStatus(() => getWorkflowUpdateStatus(fullName))
      : null,
  };
}

/** Whether this person is offered **Update workflows** here (#4340); the workflow is read, and GitHub asked about the person, only once the onboarding pull request has merged. */
function workflowUpdateOfferedFor(
  fullName: string,
  repoInfo: OverviewPanels["repoInfo"],
): Promise<boolean> {
  return workflowUpdateOffered(
    repoInfo && {
      full_name: fullName,
      onboarding_pr_merged: repoInfo.onboarding_pr_merged === true,
    },
    {
      ingestWorkflow: () =>
        getRepoFileContent(fullName, LORE_INGEST_WORKFLOW_PATH),
      hasWrite: async () => {
        const access = await repoAccess(fullName, "write");

        return access.status === "ok" && access.data.allowed;
      },
    },
  );
}

function buildEnrollmentChecks(
  panels: OverviewPanels,
  chunkSummary: { count: number; convention_files: string[] },
) {
  return computeEnrollmentChecks({
    ...enrollmentFromRepo(panels.repoInfo),
    chunkCount: chunkSummary.count,
    hasConventions: chunkSummary.convention_files.length > 0,
    githubFiles: panels.githubFiles,
    webhook: panels.webhook,
    localMcp: {
      developerCount: panels.localMcpRow?.devs ?? 0,
      lastActivity: isoTimestamp(panels.localMcpRow?.last),
    },
  });
}

/** The eight panel reads, all fail-soft and all in one batch: page latency is the slowest call, not their sum (#1030). Both halves are started before either is awaited, so splitting them costs no round trip. */
async function fetchOverviewPanels(fullName: string) {
  const [repoPanels, integrationPanels] = await Promise.all([
    fetchRepoPanels(fullName),
    fetchIntegrationPanels(fullName),
  ]);

  return { ...repoPanels, ...integrationPanels };
}

/** What the repo itself says: its README, its record, its recent work. Every read is fail-soft — a panel that cannot load renders empty rather than taking the page down with it. */
async function fetchRepoPanels(fullName: string) {
  const [readme, repoInfo, recentTasks, latestEvents] = await Promise.all([
    getReadme(fullName).catch(() => null),
    getRepo(fullName).then((result) =>
      result.status === "ok" ? result.data : null,
    ),
    getRepoTasks(fullName, 5).then((r) =>
      r.status === "ok" ? r.data.tasks : [],
    ),
    // Latest event-bus activity; the full infinite-scrolling list is at /repos/:o/:r/events.
    getRepoEvents(fullName, 10).then((r) =>
      r.status === "ok" ? (r.data.events as unknown as RepoEvent[]) : [],
    ),
  ]);

  return { readme, repoInfo, recentTasks, latestEvents };
}

/** How well the repo is wired into Lore: its session, its onboarding files, its webhook, its weekly task count. Fail-soft in the same way, and each figure falls back to null rather than to zero — "not known" is not "none". */
async function fetchIntegrationPanels(fullName: string) {
  const [localMcpRow, githubFiles, webhook, activityCounts] = await Promise.all(
    [
      getRepoSessions(fullName).then((r) =>
        r.status === "ok" ? r.data : null,
      ),
      fetchOnboardingFiles(fullName),
      getWebhookStatus(fullName).catch(() => null),
      getRepoActivityCounts(fullName).then((r) =>
        r.status === "ok" ? r.data : { tasks: null },
      ),
    ],
  );

  return { localMcpRow, githubFiles, webhook, activityCounts };
}

/** The onboarding files Lore expects a repo to carry, each reported as null when the read fails. */
function fetchOnboardingFiles(fullName: string) {
  return checkRepoFiles(fullName, [
    "AGENTS.md",
    ".github/workflows/lore-ingest.yml",
  ]).catch(() => ({
    "AGENTS.md": null,
    ".github/workflows/lore-ingest.yml": null,
  }));
}
