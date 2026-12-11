import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "..");

const APP_CLIENT =
  /projectFor\(\s*[^,()]*(\([^()]*\))?[^,()]*\)|(?<!function )projectOn\(|getOctokit\(|onboardedProject\(|new PlatformGitHub\(\s*process\.env|buildOctokit\(\s*process\.env|getGitHubToken\(/g;

const REVIEWED_APP_CLIENT_SITES: Record<string, number> = {
  "app/register-planning.ts": 1,
  "outbound/github-client-auth.ts": 2,
  "outbound/github-client.ts": 3,
  "outbound/project-boot.ts": 1,
  "transport/http/acting-project.ts": 1,
  "transport/routes/agent-definitions/activity.ts": 1,
  "transport/routes/agent-definitions/agent-writes.ts": 2,
  "transport/routes/agent-definitions/agents.ts": 2,
  "transport/routes/analytics/activity.ts": 2,
  "transport/routes/assembly-lines/run-dod.ts": 1,
  "transport/routes/auto-merge/auto-merge.ts": 1,
  "transport/routes/backlog/backlog.ts": 1,
  "transport/routes/changelog/changelog.ts": 1,
  "transport/routes/code-review/code-review.ts": 1,
  "transport/routes/context/chunks-browse.ts": 1,
  "transport/routes/daily-digest/daily-digest.ts": 1,
  "transport/routes/explain/explain-code.ts": 1,
  "transport/routes/floor/git-credential-deps.ts": 1,
  "transport/routes/ingest/event-payload.ts": 1,
  "transport/routes/ingest/ingest-delta-deps.ts": 5,
  "transport/routes/issues/issue-search.ts": 1,
  "transport/routes/onboarding/onboarding-validate.ts": 2,
  "transport/routes/plans/plan-run-stream-token.ts": 1,
  "transport/routes/plans/plan-verbs-for.ts": 1,
  "transport/routes/plans/repo-plan.ts": 1,
  "transport/routes/release/release-now.ts": 1,
  "transport/routes/repo-lines/repo-lines.ts": 1,
  "transport/routes/repos/chunks.ts": 1,
  "transport/routes/repos/ci-failures.ts": 1,
  "transport/routes/repos/ci-job-log.ts": 1,
  "transport/routes/repos/github-read.ts": 2,
  "transport/routes/repos/issue.ts": 1,
  "transport/routes/repos/org-settings.ts": 1,
  "transport/routes/repos/pr-status.ts": 1,
  "transport/routes/repos/pull-files.ts": 1,
  "transport/routes/repos/reconcile-repo.ts": 1,
  "transport/routes/repos/repo-record.ts": 1,
  "transport/routes/repos/station-data.ts": 4,
  "transport/routes/repos/station-task-routes.ts": 3,
  "transport/routes/repos/workflow-update-status.ts": 1,
  "transport/routes/spec-tickets/spec-tickets.ts": 1,
  "transport/routes/spec-upkeep/spec-upkeep.ts": 1,
  "transport/routes/tasks/task-by-pr.ts": 1,
  "transport/routes/tasks/task-timeline.ts": 1,
  "transport/routes/tasks/task-views.ts": 1,
  "transport/routes/tickets/ticket-search.ts": 1,
  "transport/routes/trace/trace.ts": 1,
  "transport/routes/triage/triage.ts": 1,
  "transport/routes/two-key.ts": 1,
  "transport/routes/webhooks/onboarding-webhook.ts": 1,
  "transport/routes/webhooks/webhook.ts": 1,
  "work/auth/maker-membership.ts": 1,
  "work/chunks/reconcile-orphans.ts": 1,
  "work/context/context-builder-deps.ts": 2,
  "work/pack/production-export-deps.ts": 1,
  "work/repo/github-repo-identity.ts": 1,
  "work/repo/installation-repos.ts": 1,
  "work/spec-trace/ingest-github-fetch.ts": 1,
  "work/utopia/docs/ingested-doc-mirror.ts": 1,
  "work/utopia/docs/mirror-doc.ts": 1,
  "work/utopia/kind-source.ts": 1,
  "work/utopia/repo-mirror.ts": 1,
  "work/utopia/test-coverage/coverage-backfill-deps.ts": 1,
  "work/utopia/test-coverage/mirror-coverage.ts": 2,
  "work/utopia/utopia-backfill.ts": 1,
  "work/webhook/webhook-manage.ts": 2,
};

describe("where lore-api takes the App's GitHub client", () => {
  it("takes the App's GitHub client only at the reviewed sites", () => {
    expect(appClientSites()).toEqual(REVIEWED_APP_CLIENT_SITES);
  });
});

function appClientSites(): Record<string, number> {
  const sites = sourceFiles(SRC).flatMap((path) => {
    const found = readFileSync(path, "utf8").match(APP_CLIENT)?.length ?? 0;

    return found > 0 ? [[relative(SRC, path), found] as const] : [];
  });

  return Object.fromEntries(sites.sort(([a], [b]) => a.localeCompare(b)));
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);

    if (entry.isDirectory()) {
      return sourceFiles(path);
    }

    return isProductionSource(entry.name) ? [path] : [];
  });
}

function isProductionSource(name: string): boolean {
  return (
    name.endsWith(".ts") &&
    !name.includes(".test.") &&
    !name.includes(".fixtures.")
  );
}
