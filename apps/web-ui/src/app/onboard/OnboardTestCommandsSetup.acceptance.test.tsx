// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@/lib/theme/ThemeProvider";
import { TEST_COMMAND_SETUP_PROMPT } from "@/lib/test-command-setup-prompt";
import OnboardView from "./OnboardView";

describe("OnboardView test commands setup", () => {
  beforeEach(() => {
    installMatchMedia();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders TestCommandsSetup with the copyable setup prompt on the onboard view", () => {
    render(
      <ThemeProvider>
        <OnboardView onboarded={[]} onboardRepoAction={submitOnboard} />
      </ThemeProvider>,
    );

    expect(
      screen.getByText("Set up test commands").closest("summary"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        (_content, element) =>
          element?.tagName === "PRE" &&
          element.textContent === TEST_COMMAND_SETUP_PROMPT,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });
});

async function submitOnboard() {
  return null;
}

function installMatchMedia(): void {
  const mediaQueryList = {
    matches: false,
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  };

  Object.defineProperty(window, "matchMedia", {
    value: vi.fn(() => mediaQueryList),
    configurable: true,
    writable: true,
  });
}
