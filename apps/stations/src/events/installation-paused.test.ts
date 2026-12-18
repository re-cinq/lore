import { describe, expect, it, vi } from "vitest";
import type { IssueRef } from "@re-cinq/lore-shared/project/lib/github-port.js";
import type {
  LoopTickDeps,
  StartedTicket,
} from "@re-cinq/lore-shared/backlog/implementation-loop-tick.js";

const store = vi.hoisted(() => ({
  allRepos: async (): Promise<string[]> => [],
  activeRepos: async (): Promise<string[]> => [],
}));

vi.mock("../outbound/queues.js", () => ({ settings: () => store }));

import { installationActive } from "./installation-paused.js";
import { loopTicketStartHandlers } from "./loop-ticket-start-handlers.js";

const REPO = "suspended-org/svc";

const issue: IssueRef = {
  repo: REPO,
  number: 9,
  title: "Ticket 9",
  state: "open",
  labels: [],
  url: `https://gh/${REPO}/issues/9`,
  createdAt: "2026-08-01T00:00:00Z",
};

function ticketStart(gate: (repo: string) => Promise<boolean>) {
  const started: StartedTicket[] = [];
  const tick: LoopTickDeps = {
    started: async (ticket) => {
      started.push(ticket);
    },
    listRepos: async () => [REPO],
    rawSettings: async () => ({ implementation_loop: { enabled: true } }),
    isOnboarded: async () => true,
    openTicketRunIssues: async () => [],
    openTicketPrIssues: async () => [],
    activeTaskByIssue: async () => null,
    listIssues: async () => [issue],
    createTask: async () => ({ task_id: "task-9" }),
    setTaskColumns: async () => {},
    branchExists: async () => false,
    branchMerged: async () => undefined,
    openPrForBranch: async () => null,
    openBlockers: async () => [],
    getIssue: async () => issue,
    issueEvents: async () => [],
  };
  const handler = loopTicketStartHandlers({
    tick,
    installationActive: gate,
  }).get("loop.ticket.start")!;
  const start = () =>
    handler({ repo: REPO, issue_number: 9 }).then(
      () => "settled",
      (error: Error) => error.message,
    );

  return { start, started };
}

describe("loop.ticket.start under a paused installation (FR-584)", () => {
  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-584" })(
    "starts no ticket while the organization is suspended or uninstalled",
    async () => {
      const { start, started } = ticketStart(async () => false);

      expect({ result: await start(), started }).toEqual({
        result: "settled",
        started: [],
      });
    },
  );

  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-584" })(
    "refuses rather than starts the ticket when the installation check errors",
    async () => {
      const { start, started } = ticketStart(async () => {
        throw new Error("installations store unavailable");
      });

      expect({ result: await start(), started }).toEqual({
        result: "installations store unavailable",
        started: [],
      });
    },
  );
});

describe("installationActive (FR-584)", () => {
  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-584" })(
    "answers false for a stored repository its organization's installation no longer lists as active",
    async () => {
      store.allRepos = async () => [REPO, "active-org/app"];
      store.activeRepos = async () => ["active-org/app"];

      expect({
        paused: await installationActive(REPO),
        active: await installationActive("active-org/app"),
      }).toEqual({ paused: false, active: true });
    },
  );

  it.extend({ spec: "specs/github-decides-repo-access/spec.md#FR-584" })(
    "refuses rather than answers active when the repository store errors",
    async () => {
      const settle = (p: Promise<boolean>) =>
        p.then(
          (active) => (active ? "active" : "paused"),
          () => "refused",
        );

      store.allRepos = async () => [REPO];
      store.activeRepos = async () => {
        throw new Error("statement timeout");
      };
      const activeFails = await settle(installationActive(REPO));

      store.allRepos = async () => {
        throw new Error("connection terminated");
      };
      store.activeRepos = async () => [];
      const storedFails = await settle(installationActive(REPO));

      expect({ activeFails, storedFails }).toEqual({
        activeFails: "refused",
        storedFails: "refused",
      });
    },
  );
});
