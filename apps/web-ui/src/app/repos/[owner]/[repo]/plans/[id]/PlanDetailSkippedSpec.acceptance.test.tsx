// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { PlanMeta } from "@re-cinq/planning-document";
import PlanDetailView from "./PlanDetailView";
import type { PlanRun } from "./PlanRunCard";

vi.mock("@/components/Icon", () => ({ default: () => <i /> }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
}));
vi.mock("./PlanWorkspace", () => ({
  preloadPlanEditor: vi.fn(),
  default: () => <div>editor</div>,
}));

const APPROVED_META: PlanMeta = {
  schemaVersion: 1,
  id: "p1",
  repo: "re-cinq/lore",
  type: "feature",
  templateVersion: 1,
  title: "Billing spec",
  status: "approved",
  approval: {
    approvedBy: "gedaiu",
    approvedAt: "2026-11-27T09:00:00.000Z",
  },
  version: 2,
  createdBy: "gedaiu",
  updatedAt: "2026-11-27T10:00:00.000Z",
};

const ACTIONS = {
  refine: async () => ({}),
  draftAgain: async () => ({}),
  openSocket: async () => ({ error: "unused" }),
  approve: async () => ({}),
  reopen: async () => ({}),
  retrySpecWork: async () => ({}),
  reworkSpecs: async () => ({}),
  validate: async () => ({}),
  refineAll: async () => ({}),
  generatePrototype: async () => ({}),
  deletePlan: vi.fn(async () => ({})),
  story: null,
  saveStory: async () => ({}),
  removeStory: async () => ({}),
  runState: "known" as const,
  retryRun: () => {},
};

const FINISHED_RUN: PlanRun = {
  id: "r1",
  status: "finished",
  outcome: "completed",
  reason: null,
  issueUrl: null,
  issueNumber: null,
  prUrl: "https://github.com/re-cinq/lore/pull/5",
  prNumber: 5,
  prTitle: "Add billing spec",
  prUnresolvedThreads: 0,
  specPlanSummary: null,
  specTicketsSkip: "merged into develop, the default branch is main",
  nodes: [{ nodeId: "merged", iteration: 1, outcome: "success" }],
};

describe("PlanDetailView after a spec PR merged without a spec-tickets run", () => {
  it.extend({ spec: "specs/spec-tickets/spec.md#FR47" })(
    "shows why a finished planning run's merged spec pull request started no spec-tickets run",
    () => {
      render(
        <PlanDetailView
          meta={APPROVED_META}
          run={FINISHED_RUN}
          user={{ id: "gedaiu", name: "Bogdan" }}
          {...ACTIONS}
        />,
      );

      expect(
        screen.getByText(/merged into develop, the default branch is main/),
      ).toBeInTheDocument();
    },
  );
});
