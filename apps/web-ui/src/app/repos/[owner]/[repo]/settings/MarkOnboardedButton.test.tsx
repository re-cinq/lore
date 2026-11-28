// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import MarkOnboardedButton from "./MarkOnboardedButton";

describe("MarkOnboardedButton", () => {
  it("marks the repository onboarded once and says so when the button is clicked", async () => {
    const calls: number[] = [];
    const mark = async () => {
      calls.push(1);

      return null;
    };

    render(<MarkOnboardedButton mark={mark} />);
    fireEvent.click(
      screen.getByRole("button", { name: "This repository is onboarded" }),
    );
    await screen.findByText("Marked onboarded: its loops may start work.");

    expect({
      calls: calls.length,
      said: screen.getByRole("status").textContent,
    }).toEqual({
      calls: 1,
      said: "Marked onboarded: its loops may start work.",
    });
  });
});
