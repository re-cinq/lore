// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import GithubConnectSection, {
  type GithubInstallationRow,
} from "./GithubConnectSection";

vi.mock("@/components/Icon", () => ({ default: () => <span /> }));

const INSTALLATIONS: GithubInstallationRow[] = [
  {
    installation_id: "81111111",
    account_login: "acme-corp",
    account_type: "Organization",
    repository_selection: "all",
    suspended_at: null,
    installed_at: "2026-09-10T20:00:00.000Z",
    updated_at: "2026-09-10T20:00:00.000Z",
  },
  {
    installation_id: "82222222",
    account_login: "re-cinq",
    account_type: "Organization",
    repository_selection: "selected",
    suspended_at: null,
    installed_at: "2026-09-10T20:00:00.000Z",
    updated_at: "2026-09-10T20:00:00.000Z",
  },
  {
    installation_id: "83333333",
    account_login: "labs-sandbox",
    account_type: "Organization",
    repository_selection: "all",
    suspended_at: "2026-11-20T10:00:00.000Z",
    installed_at: "2026-09-10T20:00:00.000Z",
    updated_at: "2026-11-20T10:00:00.000Z",
  },
];

afterEach(() => {
  cleanup();
});

describe("GithubConnectSection multi-organization and suspension rendering (FR-553, m-ui-1)", () => {
  it("renders multi-organization status, permission verification, and why Lore stopped acting for suspended organizations matching sketch m-ui-1", () => {
    render(
      <GithubConnectSection
        installations={INSTALLATIONS}
        installUrl="https://github.com/apps/lore-agent/installations/new"
        appHealth={{
          checked: true,
          missing_permissions: [],
          webhook_url_set: true,
        }}
      />,
    );

    const region = screen.getByRole("region", { name: "GitHub" });
    const rowTexts = within(region)
      .getAllByRole("listitem")
      .map((row) => row.textContent);

    expect(region).toHaveTextContent(
      /Accounts the Lore GitHub App is installed on/i,
    );
    expect(rowTexts).toEqual([
      expect.stringMatching(
        /acme-corp\s*Organization · all repos · Members \(read\) verified\s*Installed/,
      ),
      expect.stringMatching(
        /re-cinq\s*Organization · selected repos · Members \(read\) verified\s*Installed/,
      ),
      expect.stringMatching(
        /labs-sandbox\s*Organization · all repos · (skipped while suspended|(paused|stopped acting).*suspended)\s*Suspended/i,
      ),
    ]);
  });

  it("omits Members (read) verified when members permission is missing while still explaining why a suspended organization is skipped", () => {
    render(
      <GithubConnectSection
        installations={[INSTALLATIONS[0], INSTALLATIONS[2]]}
        installUrl="https://github.com/apps/lore-agent/installations/new"
        appHealth={{
          checked: true,
          missing_permissions: ["members"],
          webhook_url_set: true,
        }}
      />,
    );

    const region = screen.getByRole("region", { name: "GitHub" });
    const rows = within(region).getAllByRole("listitem");
    const suspendedRow = rows.find((row) =>
      row.textContent?.includes("labs-sandbox"),
    );

    expect(region).not.toHaveTextContent("Members (read) verified");
    expect(region).toHaveTextContent("The App lacks the permission members");
    expect(suspendedRow).toHaveTextContent(
      /labs-sandbox\s*Organization · all repos · (skipped while suspended|(paused|stopped acting).*suspended)\s*Suspended/i,
    );
  });
});
