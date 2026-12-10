// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import FactSeparator from "./FactSeparator";

describe("FactSeparator", () => {
  it("draws a middle dot that screen readers skip", () => {
    const { container } = render(<FactSeparator />);
    const dot = container.firstElementChild;

    expect({
      text: dot?.textContent,
      hidden: dot?.getAttribute("aria-hidden"),
    }).toEqual({ text: "·", hidden: "true" });
  });
});
