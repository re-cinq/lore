// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import SidebarNav from "./SidebarNav";
import { UsageHeader } from "./analytics/UsageHeader";
import { paletteItems } from "@/components/command-palette/palette-items";
import { navGroups } from "@/components/shell/nav-groups";
import { ICONS } from "@/lib/icon-map";
import { ThemeProvider } from "@/lib/theme/ThemeProvider";

vi.mock("next/navigation", () => ({
  usePathname: () => "/scorecard",
}));

vi.mock("next/link", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/link")>();

  return { ...actual, useLinkStatus: () => ({ pending: false }) };
});

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  process.env = { ...ORIGINAL_ENV };
  installMatchMedia();
});

afterEach(() => {
  cleanup();
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
});

describe("Scorecard side-navigation entry", () => {
  it("places Scorecard in Insights right after Analytics and Spend with icons in both sets and no tab bar", () => {
    const sidebarState = renderSidebarInsights();

    cleanup();
    const usageTabs = renderUsageTabs();

    expect({ ...sidebarState, usageTabs }).toEqual({
      insightsHrefOrder: [
        "/analytics",
        "/spend",
        "/scorecard",
        "/gaps",
        "/audit",
      ],
      insightsLabelOrder: ["Analytics", "Spend", "Scorecard", "Gaps", "Audit"],
      scorecardCurrent: "page",
      scorecardHasSvg: true,
      scorecardIconKey: "navScorecard",
      lucideIcon: expect.stringMatching(/^lucide:.+/),
      elegantIcon: expect.stringMatching(/^lucide:.+/),
      retroIcon: expect.stringMatching(/^pixelarticons:.+/),
      chicagoIcon: expect.stringMatching(/^pixelarticons:.+/),
      usageTabs: ["/analytics", "/spend"],
    });
  });

  it("ships Scorecard unconditionally from navGroups without a feature flag", () => {
    const flagKeys = Object.keys(process.env).filter((key) =>
      /FLAG|SCORECARD|FEATURE/i.test(key),
    );

    expect({
      flagKeys,
      presence: readScorecardNavPresence(),
    }).toEqual({
      flagKeys: [],
      presence: {
        sidebarHref: "/scorecard",
        paletteLabel: "Scorecard",
        paletteGroup: "insights",
        groupEntryLabel: "Scorecard",
        insightsHrefs: [
          "/analytics",
          "/spend",
          "/scorecard",
          "/gaps",
          "/audit",
        ],
      },
    });
  });

  it("withdraws Scorecard from the sidebar and command palette when its link is removed from nav-groups.ts", () => {
    const withdrawnPresence = withScorecardRemovedFromNavGroups(() =>
      readScorecardNavPresence(),
    );

    cleanup();
    const restoredPresence = readScorecardNavPresence();

    expect({ withdrawnPresence, restoredPresence }).toEqual({
      withdrawnPresence: {
        sidebarHref: null,
        paletteLabel: null,
        paletteGroup: null,
        groupEntryLabel: null,
        insightsHrefs: ["/analytics", "/spend", "/gaps", "/audit"],
      },
      restoredPresence: {
        sidebarHref: "/scorecard",
        paletteLabel: "Scorecard",
        paletteGroup: "insights",
        groupEntryLabel: "Scorecard",
        insightsHrefs: [
          "/analytics",
          "/spend",
          "/scorecard",
          "/gaps",
          "/audit",
        ],
      },
    });
  });
});

function renderSidebarInsights() {
  render(
    <ThemeProvider>
      <SidebarNav />
    </ThemeProvider>,
  );

  const nav = screen.getByRole("navigation");
  const links = within(nav)
    .getAllByRole("link")
    .map((link) => ({
      label: link.textContent,
      href: link.getAttribute("href"),
    }));
  const analyticsIndex = links.findIndex((link) => link.href === "/analytics");
  const insightsRendered = links.slice(analyticsIndex);
  const scorecardAnchor = within(nav).queryByRole("link", {
    name: "Scorecard",
  });

  return {
    insightsHrefOrder: insightsRendered.map((link) => link.href),
    insightsLabelOrder: insightsRendered.map((link) => link.label),
    scorecardCurrent: scorecardAnchor?.getAttribute("aria-current") ?? null,
    scorecardHasSvg: Boolean(scorecardAnchor?.querySelector("svg")),
    ...scorecardIconSet(),
  };
}

function scorecardIconSet() {
  const iconName = insightsEntryFor("/scorecard")?.icon;

  return {
    scorecardIconKey: iconName ?? null,
    lucideIcon: iconFor("lore", iconName),
    elegantIcon: iconFor("elegant", iconName),
    retroIcon: iconFor("retro", iconName),
    chicagoIcon: iconFor("chicago", iconName),
  };
}

function renderUsageTabs(): (string | null)[] {
  render(<UsageHeader active="activity" />);

  return screen.getAllByRole("link").map((link) => link.getAttribute("href"));
}

function withScorecardRemovedFromNavGroups<T>(run: () => T): T {
  const insightsGroup = navGroups.find((group) => group.label === "Insights");

  if (!insightsGroup) {
    throw new Error("Insights group missing from navGroups");
  }
  const originalLinks = [...insightsGroup.links];

  insightsGroup.links.splice(
    0,
    insightsGroup.links.length,
    ...originalLinks.filter((link) => link.href !== "/scorecard"),
  );

  try {
    return run();
  } finally {
    insightsGroup.links.splice(0, insightsGroup.links.length, ...originalLinks);
  }
}

function readScorecardNavPresence() {
  render(
    <ThemeProvider>
      <SidebarNav />
    </ThemeProvider>,
  );

  const nav = screen.getByRole("navigation");
  const scorecardLink = within(nav).queryByRole("link", { name: "Scorecard" });
  const allHrefs = within(nav)
    .getAllByRole("link")
    .map((link) => link.getAttribute("href"));
  const analyticsIndex = allHrefs.indexOf("/analytics");
  const paletteEntry = paletteItems("").find(
    (entry) => entry.href === "/scorecard",
  );
  const groupEntry = insightsEntryFor("/scorecard");

  return {
    sidebarHref: scorecardLink ? scorecardLink.getAttribute("href") : null,
    paletteLabel: paletteEntry ? paletteEntry.label : null,
    paletteGroup: paletteEntry ? paletteEntry.group : null,
    groupEntryLabel: groupEntry ? groupEntry.label : null,
    insightsHrefs: allHrefs.slice(analyticsIndex),
  };
}

function insightsEntryFor(href: string) {
  const insightsGroup = navGroups.find((group) => group.label === "Insights");

  return insightsGroup
    ? (insightsGroup.links.find((link) => link.href === href) ?? null)
    : null;
}

function iconFor(
  family: keyof typeof ICONS,
  iconName: keyof (typeof ICONS)["lore"] | undefined,
): string | null {
  return iconName ? ICONS[family][iconName] : null;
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
