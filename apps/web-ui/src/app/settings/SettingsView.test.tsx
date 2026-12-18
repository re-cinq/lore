// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import SettingsView from "./SettingsView";

vi.mock("@/components/Icon", () => ({ default: () => <span /> }));

vi.mock("@/components/ThemeSwitcher", () => ({
  default: () => <div data-testid="theme-switcher" />,
}));

const action = vi.fn();

function renderView(
  over: Partial<React.ComponentProps<typeof SettingsView>> = {},
) {
  return render(
    <SettingsView
      apiUrl="https://lore-api.example.com"
      repoCount={7}
      totalTasks={42}
      tasksToday={3}
      saveSettings={action}
      slackPeopleLines=""
      slackPeopleRejected={[]}
      saveSlackPeople={action}
      contextProvider=""
      contextModel=""
      saveContextModel={action}
      sessionLengthHours=""
      saveSessionLength={action}
      githubInstallations={[]}
      githubInstallUrl={null}
      packSync={null}
      githubWebUrl="https://github.com"
      syncPack={action}
      {...over}
    />,
  );
}

describe("SettingsView", () => {
  it("renders the page heading and all section headings", () => {
    renderView();
    const sections = screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent);

    expect(sections).toEqual([
      "Appearance",
      "GitHub",
      "Platform",
      "Slack people",
      "Sign-in session",
      "Context builder",
      "Developer install",
    ]);
    expect(screen.getByTestId("theme-switcher")).toBeInTheDocument();
  });

  it("shows the Pack card between Platform and Slack people when acme/lore-pack is configured", () => {
    renderView({
      packSync: {
        repo: "acme/lore-pack",
        ref: null,
        commit: "9a7b72d96c4cbaadf77c7bcdc9f885dfb099c36d",
        applied_at: "2026-11-17T10:30:00.000Z",
        agent_count: 3,
        line_count: 1,
        extra_count: 2,
        refused_files: [],
        agents: [],
        agent_files: [],
        pipelines: [],
        skill_count: 0,
        skills: [],
        error: null,
        error_at: null,
      },
    });

    expect(
      screen
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent)
        .slice(2, 5),
    ).toEqual(["Platform", "Pack", "Slack people"]);
  });

  it("shows no Pack card while no pack is configured", () => {
    renderView();

    expect(screen.queryByRole("heading", { name: "Pack" })).toBeNull();
  });

  it("renders the three stat cards with their numeric values", () => {
    renderView();
    expect(
      within(screen.getByText("Onboarded Repos").parentElement!).getByText("7"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByText("Total Tasks").parentElement!).getByText("42"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByText("Tasks Today").parentElement!).getByText("3"),
    ).toBeInTheDocument();
  });

  it("renders zero in the stat cards when counts are zero", () => {
    renderView({ repoCount: 0, totalTasks: 0, tasksToday: 0 });
    expect(
      within(screen.getByText("Onboarded Repos").parentElement!).getByText("0"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByText("Total Tasks").parentElement!).getByText("0"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByText("Tasks Today").parentElement!).getByText("0"),
    ).toBeInTheDocument();
  });

  it("wires the platform-config form field to the current api_url", () => {
    const { container } = renderView();

    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
    expect(container.querySelector('input[name="api_url"]')).toHaveValue(
      "https://lore-api.example.com",
    );
    expect(
      container.querySelector('input[name="ingest_token"]'),
    ).not.toBeInTheDocument();
  });

  it("uses an empty default in the platform-config form when api_url is blank", () => {
    const { container } = renderView({ apiUrl: "" });

    expect(container.querySelector('input[name="api_url"]')).toHaveValue("");
  });

  it("renders the npx install command with the api url and no token", () => {
    renderView();
    const pre = screen.getByText(/npx -y @re-cinq\/lore-mcp@latest setup/);

    expect(pre.textContent).toBe(
      "LORE_API_URL=https://lore-api.example.com npx -y @re-cinq/lore-mcp@latest setup",
    );
    expect(pre.textContent).not.toContain("git clone");
    expect(pre.textContent).not.toContain("ingest-token");
  });

  it("renders the bare npx install command when api url is blank", () => {
    renderView({ apiUrl: "" });
    const pre = screen.getByText(/npx -y @re-cinq\/lore-mcp@latest setup/);

    expect(pre.textContent).toBe("npx -y @re-cinq/lore-mcp@latest setup");
  });

  it("renders the GitHub section with the connected re-cinq organization", () => {
    renderView({
      githubInstallations: [
        {
          installation_id: "81234567",
          account_login: "re-cinq",
          account_type: "Organization",
          repository_selection: "selected",
          suspended_at: null,
          installed_at: "2026-09-10T20:00:00.000Z",
          updated_at: "2026-09-10T20:00:00.000Z",
        },
      ],
      githubInstallUrl: "https://github.com/apps/lore-agent/installations/new",
    });

    expect(
      screen.getByRole("heading", { level: 2, name: "GitHub" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("listitem")).toHaveTextContent(
      "re-cinqOrganization · selected repos",
    );
  });
});
