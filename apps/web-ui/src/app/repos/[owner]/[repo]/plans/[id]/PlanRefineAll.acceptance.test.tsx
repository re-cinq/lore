// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { PlanMeta } from "@re-cinq/planning-document";
import { planWith, textBlock } from "@re-cinq/planning-document/testing";
import { createMemoryHub } from "@re-cinq/planning-editor";
import PlanEditorPanel from "./PlanEditorPanel";
import type { PlanUser } from "@/lib/plan-user";
import type { PlanPageState } from "@/lib/plan-page-state";

const META: PlanMeta = {
  schemaVersion: 1,
  id: "p1",
  repo: "re-cinq/lore",
  type: "feature",
  templateVersion: 1,
  title: "Test Plan",
  status: "draft",
  approval: null,
  version: 2,
  createdBy: "gedaiu",
  updatedAt: "2026-09-21T10:00:00.000Z",
};

const settledComment = (commentId: string) =>
  textBlock("comment", { commentId, resolved: true, used: false }, "text");

const hubs = {
  settled: createMemoryHub({
    meta: META,
    blocks: planWith("feature", {
      intent: [settledComment("c1")],
      scope: [settledComment("c2")],
      kpis: [settledComment("c3")],
      prototype: [settledComment("c4")],
    }),
  }),
  quiet: createMemoryHub({ meta: META, blocks: planWith("feature", {}) }),
};

let openHub = hubs.settled;

vi.mock("@/lib/live-socket/plan-provider", () => ({
  planProvider: () => ({
    provider: {
      document: openHub.doc,
      awareness: null,
      synced: true,
      on: () => {},
      destroy: () => {},
    },
    destroy: () => {},
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
}));

vi.mock("@/components/Icon", () => ({ default: () => <i /> }));

vi.mock("@/lib/live-socket/LiveSocketProvider", () => ({
  useLiveSocket: () => ({}),
}));

const USER: PlanUser = { id: "u1", name: "Test User" };

function renderPanel(
  state: PlanPageState,
  refineAll: () => Promise<{ error?: string }> = async () => ({}),
) {
  return render(
    <PlanEditorPanel
      meta={META}
      user={USER}
      state={state}
      prUrl={null}
      prNumber={null}
      prTitle={null}
      prUnresolvedThreads={null}
      story={null}
      onRefineFailures={() => {}}
      refine={async () => ({})}
      openSocket={async () => ({ documentName: "test", token: "tok" })}
      approve={async () => ({})}
      reopen={async () => ({})}
      retrySpecWork={async () => ({})}
      reworkSpecs={async () => ({})}
      validate={async () => ({})}
      refineAll={refineAll}
      generatePrototype={async () => ({})}
    />,
  );
}

describe("Refine all", () => {
  it("shows an enabled Refine all (3) button for 3 sections with settled input while writing", async () => {
    openHub = hubs.settled;
    renderPanel("writing");

    const button = await screen.findByRole("button", {
      name: "Refine all (3)",
    });

    expect(button).toHaveProperty("disabled", false);
  });

  it("shows a disabled Refine all (0) button when no section has settled input", async () => {
    openHub = hubs.quiet;
    renderPanel("writing");

    const button = await screen.findByRole("button", {
      name: "Refine all (0)",
    });

    expect(button).toHaveProperty("disabled", true);
  });

  it("disables Refine all (3) with the waiting reason as its title while the agent is refining", async () => {
    openHub = hubs.settled;
    renderPanel("refining");

    const button = await screen.findByRole("button", {
      name: "Refine all (3)",
    });

    expect(button).toMatchObject({
      disabled: true,
      title: "The planning agent is still refining a section",
    });
  });

  it("calls refineAll once and shows its refusal when pressed", async () => {
    openHub = hubs.settled;
    const refineAll = vi.fn(async () => ({
      error:
        "nothing to refine: no answered question or resolved thread is waiting",
    }));

    renderPanel("writing", refineAll);

    fireEvent.click(
      await screen.findByRole("button", { name: "Refine all (3)" }),
    );

    expect(
      await screen.findByText(
        "nothing to refine: no answered question or resolved thread is waiting",
      ),
    ).toBeTruthy();
    expect(refineAll).toHaveBeenCalledTimes(1);
  });
});
