// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { PlanMeta } from "@re-cinq/planning-document";
import { planPageState } from "@/lib/plan-page-state";
import PlanOutlineActions from "./PlanOutlineActions";
import type { AssemblyRunNode } from "@/lib/assembly-run-rows";
import type { PlanRun } from "./PlanRunCard";
import PlanRunNotice from "./PlanRunNotice";
import PlanToolbar from "./PlanToolbar";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/Icon", () => ({
  default: ({ name }: { name: string }) => <i data-testid={`icon-${name}`} />,
}));

function visit(nodeId: string, outcome: string | null): AssemblyRunNode {
  return {
    nodeId,
    iteration: 1,
    outcome,
    agentCrName: null,
    commitSha: null,
    durationSeconds: null,
  };
}

const DRAFT_META: PlanMeta = {
  schemaVersion: 1,
  id: "p1",
  repo: "re-cinq/lore",
  type: "feature",
  templateVersion: 1,
  title: "Faster checkout",
  status: "draft",
  approval: null,
  version: 2,
  createdBy: "ada",
  updatedAt: "2026-10-01T10:00:00.000Z",
};

const TOOLBAR_ACTIONS = {
  story: null,
  draftAgain: async () => ({}),
  deletePlan: async () => ({}),
  saveStory: async () => ({}),
  removeStory: async () => ({}),
};

const OUTLINE_ACTIONS = {
  approve: async () => ({}),
  reopen: async () => ({}),
  retrySpecWork: async () => ({}),
  reworkSpecs: async () => ({}),
  validate: async () => ({}),
  refineAll: async () => ({}),
  story: null,
};

function makeRun(over: Partial<PlanRun>): PlanRun {
  return {
    id: "r1",
    status: "finished",
    outcome: "completed",
    reason: null,
    issueUrl: null,
    issueNumber: null,
    prUrl: null,
    prNumber: null,
    prTitle: null,
    prUnresolvedThreads: null,
    specPlanSummary: null,
    specTicketsSkip: null,
    nodes: [],
    ...over,
  };
}

describe("Plan page across the five planning lines (FR-4.7, FR-17, FR-27)", () => {
  it.extend({ spec: "specs/7-feature-planning/spec.md#FR-4.7" })(
    "shows 'Waiting for you' and offers Regenerate plan for a draft plan with no open run",
    () => {
      const finishedCreate = makeRun({
        status: "finished",
        outcome: "completed",
        nodes: [
          visit("analyze", "success"),
          visit("plan-grounding", "success"),
        ],
      });

      render(
        <PlanToolbar
          meta={DRAFT_META}
          run={null}
          state={planPageState("draft", null)}
          {...TOOLBAR_ACTIONS}
        />,
      );
      const beforeFirstRun = {
        waiting: screen.queryByText(/Waiting for you/) !== null,
        regenerate:
          screen.queryByRole("button", { name: "Regenerate plan" }) !== null,
      };

      cleanup();
      render(
        <PlanToolbar
          meta={DRAFT_META}
          run={finishedCreate}
          state={planPageState("draft", finishedCreate)}
          {...TOOLBAR_ACTIONS}
        />,
      );
      const afterCreate = {
        waiting: screen.queryByText(/Waiting for you/) !== null,
        regenerate:
          screen.queryByRole("button", { name: "Regenerate plan" }) !== null,
      };

      expect({ beforeFirstRun, afterCreate }).toEqual({
        beforeFirstRun: { waiting: true, regenerate: true },
        afterCreate: { waiting: true, regenerate: true },
      });
    },
  );

  it.extend({ spec: "specs/7-feature-planning/spec.md#FR-27" })(
    "disables draft actions and offers no enabled Regenerate plan while a planning run is open",
    () => {
      const openSteps = [
        [visit("analyze", "success"), visit("plan-grounding", null)],
        [visit("analyze", "success"), visit("plan-pass-end", null)],
        [visit("validate", "success"), visit("plan-findings", null)],
        [visit("sketch", "success"), visit("sketch-pass-end", null)],
      ];
      const states = openSteps.map((nodes) => {
        const run = makeRun({ status: "running", outcome: null, nodes });
        const state = planPageState("draft", run);

        cleanup();
        render(
          <>
            <PlanToolbar
              meta={DRAFT_META}
              run={run}
              state={state}
              {...TOOLBAR_ACTIONS}
            />
            <PlanOutlineActions
              state={state}
              canApprove
              sectionsWaiting={0}
              prUrl={null}
              prNumber={null}
              prTitle={null}
              prUnresolvedThreads={null}
              {...OUTLINE_ACTIONS}
            />
          </>,
        );
        const regen = screen.queryByRole("button", { name: "Regenerate plan" });

        return {
          validateDisabled: screen
            .getByRole("button", { name: "Validate the plan" })
            .hasAttribute("disabled"),
          approveDisabled: screen
            .getByRole("button", { name: "Approve plan" })
            .hasAttribute("disabled"),
          regenerateEnabled: regen ? !regen.hasAttribute("disabled") : false,
        };
      });

      expect(states).toEqual(
        Array(4).fill({
          validateDisabled: true,
          approveDisabled: true,
          regenerateEnabled: false,
        }),
      );
    },
  );

  it.extend({ spec: "specs/7-feature-planning/spec.md#FR-18" })(
    "names the agent failure in PlanRunNotice when a plan-create run ends failed",
    () => {
      const failedCreate = makeRun({
        status: "failed",
        outcome: "failed",
        reason: null,
        nodes: [
          {
            ...visit("analyze", "failed"),
            failureDetail: "model quota exhausted",
          },
        ],
      });
      const state = planPageState("draft", failedCreate);

      render(
        <PlanRunNotice run={failedCreate} state={state} refineFailures={[]} />,
      );

      expect(screen.getByRole("alert").textContent).toContain(
        "model quota exhausted",
      );
    },
  );
});
