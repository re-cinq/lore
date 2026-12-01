import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { metrics } from "@opentelemetry/api";
import { startPrometheusMetrics } from "@re-cinq/lore-shared/otel/prometheus-metrics.js";
import {
  mapGitHubEvent,
  type MappedEvent,
} from "@re-cinq/lore-shared/project/events/github-map.js";
import type { EventHandler } from "@re-cinq/lore-shared/project/events/drain-loop.js";
import { buildStationHandlers } from "./handlers.js";
import { stationSubscriptions } from "./subscriptions.js";

const ORIGINAL_ENV = { ...process.env };

interface InterventionSample {
  repo: string;
  kind: string;
  value: number;
}

describe("lore_human_interventions_total from GitHub events in stations", () => {
  beforeEach(() => {
    delete process.env.FLOOR_API_URL;
    delete process.env.FLOOR_SERVICE_TOKEN;
    delete process.env.LORE_API_URL;
  });

  afterEach(() => {
    metrics.disable();
    process.env = { ...ORIGINAL_ENV };
  });

  it("maps issues.unlabeled removing lore:blocked and records lore_human_interventions_total for kind park_answered under github.com/acme/app when a person acts, ignoring lore-agent[bot] and other labels", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: 19481,
    });

    try {
      const humanEvents = mapGitHubEvent(
        "issues",
        unlabeledPayload("lore:blocked", "alice", 101),
        "d-unlabel-human",
      );
      const botEvents = mapGitHubEvent(
        "issues",
        unlabeledPayload("lore:blocked", "lore-agent[bot]", 202),
        "d-unlabel-bot",
      );
      const otherLabelEvents = mapGitHubEvent(
        "issues",
        unlabeledPayload("bug", "alice", 101),
        "d-unlabel-other",
      );
      const subscribed = stationSubscriptions({}).map((s) => s.eventName);
      const handlers = buildStationHandlers(async () => null);
      const handler = handlers.get("github.issues.unlabeled");

      await invokeAllIfReady(
        handler,
        [...humanEvents, ...botEvents, ...otherLabelEvents],
        "github.issues.unlabeled",
      );

      const samples = await scrapeInterventionSamples(19481);

      expect({
        mappedHumanEvent: hasEvent(humanEvents, "github.issues.unlabeled"),
        subscribed: subscribed.includes("github.issues.unlabeled"),
        hasHandler: handlers.has("github.issues.unlabeled"),
        samples,
      }).toEqual({
        mappedHumanEvent: true,
        subscribed: true,
        hasHandler: true,
        samples: [
          { repo: "github.com/acme/app", kind: "park_answered", value: 1 },
        ],
      });
    } finally {
      await started.stop();
    }
  });

  it("maps issues.edited on a priority-labeled issue and records lore_human_interventions_total for kind ticket_edited under github.com/acme/app when a person acts, ignoring lore-agent[bot] and unlabeled issues", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: 19482,
    });

    try {
      const humanEvents = mapGitHubEvent(
        "issues",
        editedPayload(["priority:high"], "alice", 101),
        "d-edit-human",
      );
      const botEvents = mapGitHubEvent(
        "issues",
        editedPayload(["priority:high"], "lore-agent[bot]", 202),
        "d-edit-bot",
      );
      const nonPriorityEvents = mapGitHubEvent(
        "issues",
        editedPayload(["bug"], "alice", 101),
        "d-edit-non-priority",
      );
      const subscribed = stationSubscriptions({}).map((s) => s.eventName);
      const handlers = buildStationHandlers(async () => null);
      const handler = handlers.get("github.issues.edited");

      await invokeAllIfReady(
        handler,
        [...humanEvents, ...botEvents, ...nonPriorityEvents],
        "github.issues.edited",
      );

      const samples = await scrapeInterventionSamples(19482);

      expect({
        mappedHumanEvent: hasEvent(humanEvents, "github.issues.edited"),
        subscribed: subscribed.includes("github.issues.edited"),
        hasHandler: handlers.has("github.issues.edited"),
        samples,
      }).toEqual({
        mappedHumanEvent: true,
        subscribed: true,
        hasHandler: true,
        samples: [
          { repo: "github.com/acme/app", kind: "ticket_edited", value: 1 },
        ],
      });
    } finally {
      await started.stop();
    }
  });

  it("maps the closing actor onto github.pull_request.closed and commit authors onto github.push for lore/implementation-loop branches", () => {
    const closedEvents = mapGitHubEvent(
      "pull_request",
      {
        action: "closed",
        repository: { full_name: "acme/app" },
        pull_request: {
          number: 7,
          merged: false,
          head: { ref: "lore/implementation-loop/issue-7" },
          base: { ref: "main" },
          body: "Closes #7",
          labels: [],
        },
        sender: { id: 101, login: "alice" },
      },
      "d-pr-closed-human",
    );
    const pushEvents = mapGitHubEvent(
      "push",
      {
        repository: { full_name: "acme/app" },
        ref: "refs/heads/lore/implementation-loop/issue-7",
        commits: [
          { id: "c1", author: { username: "alice", name: "Alice" } },
          {
            id: "c2",
            author: {
              username: "lore-agent[bot]",
              name: "lore-agent[bot]",
            },
          },
        ],
        sender: { id: 101, login: "alice" },
      },
      "d-push-loop",
    );
    const subscribed = stationSubscriptions({}).map((s) => s.eventName);
    const handlers = buildStationHandlers(async () => null);
    const closedEvent = closedEvents.find(
      (ev) => ev.eventName === "github.pull_request.closed",
    );
    const pushEvent = pushEvents.find((ev) => ev.eventName === "github.push");

    expect({
      closedSubscribed: subscribed.includes("github.pull_request.closed"),
      closedHasHandler: handlers.has("github.pull_request.closed"),
      closedCarriesActor: paramsContainText(closedEvent, "alice"),
      pushSubscribed: subscribed.includes("github.push"),
      pushHasHandler: handlers.has("github.push"),
      pushCarriesCommitAuthor: paramsContainText(pushEvent, "alice"),
    }).toEqual({
      closedSubscribed: true,
      closedHasHandler: true,
      closedCarriesActor: true,
      pushSubscribed: true,
      pushHasHandler: true,
      pushCarriesCommitAuthor: true,
    });
  });
});

function unlabeledPayload(labelName: string, login: string, id: number) {
  return {
    action: "unlabeled",
    repository: { full_name: "acme/app" },
    label: { name: labelName },
    issue: {
      number: 7,
      title: "Fix bug",
      body: "",
      html_url: "https://github.com/acme/app/issues/7",
      labels: [{ name: "priority:high" }],
    },
    sender: { id, login },
  };
}

function editedPayload(labels: string[], login: string, id: number) {
  return {
    action: "edited",
    repository: { full_name: "acme/app" },
    issue: {
      number: 7,
      title: "Updated title",
      body: "Updated body",
      html_url: "https://github.com/acme/app/issues/7",
      labels: labels.map((name) => ({ name })),
    },
    sender: { id, login },
  };
}

function hasEvent(events: MappedEvent[], eventName: string): boolean {
  return events.some((ev) => ev.eventName === eventName);
}

function paramsContainText(
  event: MappedEvent | undefined,
  text: string,
): boolean {
  return event !== undefined && JSON.stringify(event.params).includes(text);
}

async function invokeAllIfReady(
  handler: EventHandler | undefined,
  events: MappedEvent[],
  eventName: string,
): Promise<void> {
  if (!handler) {
    return;
  }

  for (const event of events) {
    if (event.eventName === eventName) {
      await handler(event.params);
    }
  }
}

async function scrapeInterventionSamples(
  port: number,
): Promise<InterventionSample[]> {
  const response = await fetch(`http://127.0.0.1:${port}/metrics`, {
    signal: AbortSignal.timeout(5_000),
  });
  const text = await response.text();
  const samples: InterventionSample[] = [];

  for (const line of text.split("\n")) {
    const sample = parseInterventionLine(line.trim());

    if (sample) {
      samples.push(sample);
    }
  }

  return samples;
}

function parseInterventionLine(line: string): InterventionSample | null {
  if (!line.startsWith("lore_human_interventions_total{")) {
    return null;
  }
  const match =
    /^lore_human_interventions_total\{([^}]*)\}\s+([0-9.eE+-]+)/.exec(line);

  if (!match) {
    return null;
  }
  const labels = parseLabels(match[1]);

  return {
    repo: labels.repo ?? "",
    kind: labels.kind ?? "",
    value: Number(match[2]),
  };
}

function parseLabels(rawLabels: string): Record<string, string> {
  const labels: Record<string, string> = {};

  for (const match of rawLabels.matchAll(
    /([a-zA-Z_][a-zA-Z0-9_]*)="([^"]*)"/g,
  )) {
    labels[match[1]] = match[2];
  }

  return labels;
}
