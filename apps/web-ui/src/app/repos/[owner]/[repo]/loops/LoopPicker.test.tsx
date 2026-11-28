// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { PendingMark } from "./LinkPending";
import LoopPicker from "./LoopPicker";

const loops = [
  {
    key: "implementation" as const,
    label: "Implementation loop",
    description: "",
    enabled: false,
    paused: null,
    held: null,
  },
  {
    key: "triage" as const,
    label: "Issue triage",
    description: "",
    enabled: true,
    paused: null,
    held: null,
  },
];

describe("LoopPicker", () => {
  it("renders All then one pill per loop linking to its ?loop=, marking the selected one current, with each loop's state dot", () => {
    const { getAllByRole, getAllByTestId } = render(
      <LoopPicker
        loops={loops}
        selected="triage"
        base="/repos/re-cinq/lore/loops"
      />,
    );

    expect(
      getAllByRole("link").map((a) => ({
        text: a.textContent,
        href: a.getAttribute("href"),
        current: a.getAttribute("aria-current"),
      })),
    ).toEqual([
      {
        text: "All",
        href: "/repos/re-cinq/lore/loops?loop=all",
        current: null,
      },
      {
        text: "Implementation loop",
        href: "/repos/re-cinq/lore/loops?loop=implementation",
        current: null,
      },
      {
        text: "Issue triage",
        href: "/repos/re-cinq/lore/loops?loop=triage",
        current: "page",
      },
    ]);
    expect(getAllByTestId("state-dot").map((d) => d.dataset.enabled)).toEqual([
      "false",
      "true",
    ]);
  });

  it("marks All current when all loops are shown", () => {
    const { getByRole } = render(
      <LoopPicker
        loops={loops}
        selected="all"
        base="/repos/re-cinq/lore/loops"
      />,
    );

    expect(getByRole("link", { current: "page" }).textContent).toBe("All");
  });
});

describe("PendingMark", () => {
  it("shows a spinner named Loading while a pill's page is on its way, and nothing otherwise", () => {
    const pending = render(<PendingMark pending />);
    const pendingName = pending.getByRole("status").getAttribute("aria-label");

    pending.unmount();

    const idle = render(<PendingMark pending={false} />);

    expect({ pendingName, idle: idle.queryByRole("status") }).toEqual({
      pendingName: "Loading",
      idle: null,
    });
  });

  it("paints a paused loop's dot amber while its switch stays on", () => {
    const { getAllByTestId } = render(
      <LoopPicker
        loops={[
          {
            ...loops[1],
            paused: {
              reason: "model credit exhausted",
              run_id: "run-7",
              at: "2026-10-31T09:00:00.000Z",
              until: null,
            },
          },
        ]}
        selected="all"
        base="/repos/re-cinq/lore/loops"
      />,
    );

    expect(getAllByTestId("state-dot").map((d) => d.dataset.state)).toEqual([
      "paused",
    ]);
  });

  it("draws the implementation pill amber with the sentence as its title when the loop is on but the onboarding pull request has not merged", () => {
    const { getByTestId, getAllByRole } = render(
      <LoopPicker
        loops={[
          {
            key: "implementation",
            label: "Implementation loop",
            description: "",
            enabled: true,
            paused: null,
            held: {
              guard: "not_onboarded",
              sentence:
                "On, but nothing starts: the repository's onboarding pull request has not merged",
              onboarding_pr_url: "https://github.com/re-cinq/lore/pull/12",
            },
          },
        ]}
        selected="all"
        base="/repos/re-cinq/lore/loops"
      />,
    );

    expect({
      state: getByTestId("state-dot").getAttribute("data-state"),
      title: getAllByRole("link")[1].getAttribute("title"),
    }).toEqual({
      state: "held",
      title:
        "On, but nothing starts: the repository's onboarding pull request has not merged",
    });
  });
});
