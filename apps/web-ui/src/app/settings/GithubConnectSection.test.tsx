// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import GithubConnectSection from "./GithubConnectSection";

vi.mock("@/components/Icon", () => ({ default: () => <span /> }));

const RE_CINQ = {
  installation_id: "81234567",
  account_login: "re-cinq",
  account_type: "Organization" as const,
  repository_selection: "selected" as const,
  suspended_at: null,
  installed_at: "2026-09-10T20:00:00.000Z",
  updated_at: "2026-09-10T20:00:00.000Z",
};

describe("GithubConnectSection", () => {
  it("lists re-cinq as a connected organization on selected repos", () => {
    render(
      <GithubConnectSection
        installations={[RE_CINQ]}
        installUrl="https://github.com/apps/lore-agent/installations/new"
      />,
    );

    expect(screen.getByRole("listitem")).toHaveTextContent(
      "re-cinqOrganization · selected reposInstalled",
    );
  });

  it("marks a suspended installation as Suspended rather than Installed", () => {
    render(
      <GithubConnectSection
        installations={[{ ...RE_CINQ, suspended_at: "2026-10-01T09:00:00Z" }]}
        installUrl={null}
      />,
    );

    expect(screen.getByRole("listitem")).toHaveTextContent(/Suspended$/);
  });

  it("links to installing the App on another account at the lore-agent install URL", () => {
    render(
      <GithubConnectSection
        installations={[RE_CINQ]}
        installUrl="https://github.com/apps/lore-agent/installations/new"
      />,
    );

    expect(
      screen.getByRole("link", { name: "Install on another account" }),
    ).toHaveAttribute(
      "href",
      "https://github.com/apps/lore-agent/installations/new",
    );
  });

  it("offers no install link while the App's slug is not configured", () => {
    render(
      <GithubConnectSection installations={[RE_CINQ]} installUrl={null} />,
    );

    expect(screen.queryByRole("link")).toBeNull();
  });

  it("says Lore is not connected to any GitHub account yet when none is recorded", () => {
    render(
      <GithubConnectSection
        installations={[]}
        installUrl="https://github.com/apps/lore-agent/installations/new"
      />,
    );

    expect(
      screen.getByText("Lore is not connected to any GitHub account yet."),
    ).toBeInTheDocument();
  });

  it("renders a line per missing permission and the missing webhook address", () => {
    render(
      <GithubConnectSection
        installations={[]}
        installUrl={null}
        appHealth={{
          checked: true,
          missing_permissions: ["members", "secrets"],
          webhook_url_set: false,
        }}
      />,
    );

    expect(screen.getByRole("region", { name: "GitHub" })).toHaveTextContent(
      "The App lacks the permission membersThe App lacks the permission secretsThe App has no webhook address",
    );
  });

  it("renders no missing-setting warning when permissions and webhook are complete", () => {
    render(
      <GithubConnectSection
        installations={[]}
        installUrl={null}
        appHealth={{
          checked: true,
          missing_permissions: [],
          webhook_url_set: true,
        }}
      />,
    );

    expect(
      screen.getByRole("region", { name: "GitHub" }),
    ).not.toHaveTextContent("The App");
  });

  it("explains that a suspended installation is skipped while suspended", () => {
    render(
      <GithubConnectSection
        installations={[{ ...RE_CINQ, suspended_at: "2026-10-01T09:00:00Z" }]}
        installUrl={null}
      />,
    );

    expect(screen.getByRole("listitem")).toHaveTextContent(
      "skipped while suspended",
    );
  });
});
