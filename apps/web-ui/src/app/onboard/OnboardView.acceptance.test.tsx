// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@/lib/theme/ThemeProvider";
import OnboardView from "./OnboardView";

const CROSS_ORG_AVAILABLE = [
  { full_name: "acme-corp/payments-service" },
  { full_name: "acme-corp/public-sdk" },
  { full_name: "re-cinq/lore" },
  { full_name: "re-cinq/lore-pack" },
];

const PICKER_LABEL =
  "Add a repository — available across active connected installations";

async function submitOnboard() {
  return null;
}

describe("OnboardView cross-organization repository picker (FR-552, m-ui-1)", () => {
  beforeEach(() => {
    installMatchMedia();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("labels the repository picker from sketch m-ui-1 and renders visible cross-organization Suggestions pills", () => {
    render(
      <ThemeProvider>
        <OnboardView
          onboarded={[]}
          available={CROSS_ORG_AVAILABLE}
          onboardRepoAction={submitOnboard}
        />
      </ThemeProvider>,
    );

    const input = screen.getByLabelText(PICKER_LABEL);
    const pillLabels = CROSS_ORG_AVAILABLE.map(
      ({ full_name }) =>
        screen.getByRole("button", { name: full_name }).textContent,
    );

    expect(input).toBeVisible();
    expect(screen.getByText("Suggestions:")).toBeVisible();
    expect(pillLabels).toEqual([
      "acme-corp/payments-service",
      "acme-corp/public-sdk",
      "re-cinq/lore",
      "re-cinq/lore-pack",
    ]);
  });

  it("populates the repository input when a cross-organization suggestion pill is clicked", () => {
    render(
      <ThemeProvider>
        <OnboardView
          onboarded={[]}
          available={[
            { full_name: "acme-corp/payments-service" },
            { full_name: "re-cinq/lore" },
          ]}
          onboardRepoAction={submitOnboard}
        />
      </ThemeProvider>,
    );

    const input = screen.getByLabelText(PICKER_LABEL) as HTMLInputElement;

    fireEvent.click(
      screen.getByRole("button", { name: "acme-corp/payments-service" }),
    );
    expect(input.value).toBe("acme-corp/payments-service");

    fireEvent.click(screen.getByRole("button", { name: "re-cinq/lore" }));
    expect(input.value).toBe("re-cinq/lore");
  });
});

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
