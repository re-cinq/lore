// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import PresenceDot from "./PresenceDot";

describe("PresenceDot", () => {
  it("is yellow and named for west still holding an older version of loop-tdd", () => {
    const { getByTestId } = render(
      <PresenceDot
        model="claude-sonnet-5-5"
        presence={{
          state: "some",
          latest: "h2",
          clusters: [
            { id: "east", hash: "h2", current: true },
            { id: "west", hash: "h1", current: false },
          ],
        }}
      />,
    );
    const dot = getByTestId("presence-dot");

    expect({
      state: dot.dataset.state,
      name: dot.getAttribute("aria-label"),
    }).toEqual({
      state: "some",
      name: "Not live everywhere yet. Latest: east. Older version: west",
    });
  });

  it("draws claude-sonnet-5-5's dot red, named for the model, when no cluster can run it though every cluster holds it", () => {
    const { getByTestId } = render(
      <PresenceDot
        presence={{
          state: "all",
          latest: "h1",
          clusters: [{ id: "east", hash: "h1", current: true }],
          modelAvailable: false,
        }}
        model="claude-sonnet-5-5"
      />,
    );
    const dot = getByTestId("presence-dot");

    expect({
      state: dot.dataset.state,
      name: dot.getAttribute("aria-label"),
    }).toEqual({
      state: "none",
      name: "Model claude-sonnet-5-5 is not available on any cluster. On every cluster: east",
    });
  });
});
