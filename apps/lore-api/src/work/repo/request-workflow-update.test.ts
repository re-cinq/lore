import { describe, expect, it } from "vitest";
import { InMemoryAudit } from "@re-cinq/lore-shared/project/audit/audit-memory.js";
import { InMemoryEventReporter } from "@re-cinq/lore-shared/project/events/event-reporter-memory.js";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import { InMemorySettings } from "@re-cinq/lore-shared/project/settings/settings-memory.js";
import {
  WORKFLOW_UPDATE_REQUESTED,
  requestWorkflowUpdate,
  type WorkflowUpdateDeps,
} from "./request-workflow-update.js";

const DANA = { githubId: 4711, login: "dana" };
const NOON = new Date("2026-12-07T12:00:20Z");

async function world(
  seed: {
    merged?: boolean;
    mirrorOf?: string;
    suspended?: boolean;
    movesOn?: boolean;
    eventFails?: boolean;
  } = {},
) {
  const settings = new InMemorySettings([
    { full_name: "acme/app", onboarding_pr_merged: seed.merged ?? true },
    ...(seed.mirrorOf
      ? [
          {
            full_name: seed.mirrorOf,
            onboarding_pr_merged: true,
            settings: { public_mirror: "acme/app" },
          },
        ]
      : []),
  ]);
  const installations = new InMemoryGithubInstallations();

  await installations.upsert({
    installationId: "1",
    accountLogin: "acme",
    accountType: "Organization",
    suspendedAt: seed.suspended ? new Date("2026-12-01T00:00:00Z") : null,
  } as never);
  const report = new InMemoryEventReporter();
  const audit = new InMemoryAudit();
  const failing = {
    insert: () => Promise.reject(new Error("pipeline.events is unreachable")),
  };
  const deps: WorkflowUpdateDeps = {
    settings,
    installations,
    atomically: async (work) => {
      const kept = { audit: audit.entries.length, events: report.rows.length };

      await work({ audit, report: seed.eventFails ? failing : report }).catch(
        (error: unknown) => {
          audit.entries.length = kept.audit;
          report.rows.length = kept.events;
          throw error;
        },
      );
    },
    movesOn: seed.movesOn ?? false,
    now: () => NOON,
  };

  return { deps, report, audit };
}

async function refusalOf(deps: WorkflowUpdateDeps) {
  return requestWorkflowUpdate(deps, "acme/app", DANA).then(
    () => null,
    (error: { output?: { statusCode: number }; message: string }) => ({
      status: error.output?.statusCode,
      message: error.message,
    }),
  );
}

describe("a request to update one repository's Lore workflows", () => {
  it("puts one event naming the repository on the bus, carrying whether the repository moves are on", async () => {
    const { deps, report } = await world({ movesOn: true });

    await requestWorkflowUpdate(deps, "acme/app", DANA);

    expect(
      report.rows.map((row) => ({
        name: row.event_name,
        source: row.source,
        params: row.params,
      })),
    ).toEqual([
      {
        name: WORKFLOW_UPDATE_REQUESTED,
        source: "internal",
        params: { repo: "acme/app", moves_on: true },
      },
    ]);
  });

  it("carries the moves as off when the install has not switched them on", async () => {
    const { deps, report } = await world({ movesOn: false });

    await requestWorkflowUpdate(deps, "acme/app", DANA);

    expect(report.rows[0]?.params).toEqual({
      repo: "acme/app",
      moves_on: false,
    });
  });

  it("writes an audit row naming the person by GitHub numeric id, the repository and the event", async () => {
    const { deps, audit, report } = await world();

    await requestWorkflowUpdate(deps, "acme/app", DANA);

    expect(audit.entries).toEqual([
      {
        event_type: "workflow_update_requested",
        repo: "acme/app",
        actor: "person:4711",
        payload: {
          event: WORKFLOW_UPDATE_REQUESTED,
          dedupe_key: report.rows[0]?.dedupe_key,
          github_id: 4711,
          login: "dana",
        },
      },
    ]);
  });

  it("fails the request, and keeps neither the audit row nor an event, when the event cannot be written after the audit row", async () => {
    const { deps, audit, report } = await world({ eventFails: true });

    await expect(requestWorkflowUpdate(deps, "acme/app", DANA)).rejects.toThrow(
      "pipeline.events is unreachable",
    );
    expect({ audit: audit.entries, events: report.rows }).toEqual({
      audit: [],
      events: [],
    });
  });

  it("names a token caller as no person in the audit row", async () => {
    const { deps, audit } = await world();

    await requestWorkflowUpdate(deps, "acme/app", null);

    expect(audit.entries.map((entry) => entry.actor)).toEqual(["token"]);
  });

  it("produces one event for two requests in a row, so the stations run the case once", async () => {
    const { deps, report } = await world();

    await requestWorkflowUpdate(deps, "acme/app", DANA);
    await requestWorkflowUpdate(deps, "acme/app", DANA);

    expect(report.rows.map((row) => row.dedupe_key)).toEqual([
      "workflow-update:acme/app:2026-12-07T12:00Z",
    ]);
  });

  it("produces a new event for a request in a later minute", async () => {
    const { deps, report } = await world();

    await requestWorkflowUpdate(deps, "acme/app", DANA);
    await requestWorkflowUpdate(
      { ...deps, now: () => new Date("2026-12-07T12:01:00Z") },
      "acme/app",
      DANA,
    );

    expect(report.rows.map((row) => row.dedupe_key)).toEqual([
      "workflow-update:acme/app:2026-12-07T12:00Z",
      "workflow-update:acme/app:2026-12-07T12:01Z",
    ]);
  });

  it("refuses a repository whose onboarding pull request has not merged, with the reason, and produces no event", async () => {
    const { deps, report, audit } = await world({ merged: false });

    expect({
      refusal: await refusalOf(deps),
      events: report.rows,
      audit: audit.entries,
    }).toEqual({
      refusal: {
        status: 409,
        message:
          "acme/app is not onboarded: its onboarding pull request has not merged",
      },
      events: [],
      audit: [],
    });
  });

  it("refuses a mirror with the reason and produces no event", async () => {
    const { deps, report, audit } = await world({ mirrorOf: "acme/private" });

    expect({
      refusal: await refusalOf(deps),
      events: report.rows,
      audit: audit.entries,
    }).toEqual({
      refusal: {
        status: 400,
        message: "acme/app is already the public mirror of acme/private",
      },
      events: [],
      audit: [],
    });
  });

  it("refuses a repository whose App installation is not active, with the reason, and produces no event", async () => {
    const { deps, report, audit } = await world({ suspended: true });

    expect({
      refusal: await refusalOf(deps),
      events: report.rows,
      audit: audit.entries,
    }).toEqual({
      refusal: {
        status: 403,
        message:
          "acme's GitHub App installation is suspended or uninstalled; acme/app is paused until it is active again",
      },
      events: [],
      audit: [],
    });
  });
});
