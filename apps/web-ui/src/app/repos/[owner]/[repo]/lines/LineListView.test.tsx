// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import LineListView from "./LineListView";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

describe("LineListView", () => {
  it("lists triage-experiment with its floor id and a Start button", () => {
    render(
      <LineListView
        repo="acme/widgets"
        lines={[
          {
            name: "triage-experiment",
            floor_id: "acme-widgets-triage-experiment",
          },
        ]}
      />,
    );

    expect({
      name: screen.getByRole("heading", { name: "triage-experiment" })
        .textContent,
      floorId: screen.getByText("acme-widgets-triage-experiment").textContent,
      starts: screen.getAllByRole("button", { name: "Start" }).length,
    }).toEqual({
      name: "triage-experiment",
      floorId: "acme-widgets-triage-experiment",
      starts: 1,
    });
  });

  it("says the repository has no .lore/lines yet, with no Start button, when it lists none", () => {
    render(<LineListView repo="acme/widgets" lines={[]} />);

    expect({
      said: document.querySelector(".empty-state")?.textContent,
      statusRegions: screen.queryAllByRole("status").length,
      starts: screen.queryAllByRole("button").length,
    }).toEqual({
      said: "This repository has no .lore/lines/ yet. A folder there with an assembly-line.yaml becomes a line of its own, which you can start from this page.",
      statusRegions: 0,
      starts: 0,
    });
  });
});
