// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import EnrollmentSection from "./EnrollmentSection";
import type { Check } from "@/lib/enrollment";

vi.mock("./Icon", () => ({ default: () => null }));

const checks: Check[] = [
  {
    id: "onboarded",
    label: "Onboarded",
    status: "pass",
    detail: "since 2026-01-01",
  },
  {
    id: "onboarding-pr",
    label: "Onboarding PR merged",
    status: "warn",
    link: { href: "https://gh/pr/1", text: "review & merge" },
  },
  {
    id: "gh:.github/workflows/lore-ingest.yml",
    label: ".github/workflows/lore-ingest.yml on GitHub",
    status: "fail",
    detail: "missing",
  },
];

describe("EnrollmentSection", () => {
  it("renders the review & merge link and the pass summary", () => {
    render(<EnrollmentSection checks={checks} />);

    expect(
      screen.getByRole("link", { name: "review & merge" }),
    ).toHaveAttribute("href", "https://gh/pr/1");
    expect(screen.getByText("1/3 checks passing")).toBeInTheDocument();
  });

  it("shows exactly one button for a repo missing two files: Open enrolment PR, never one per file", () => {
    const missing = (path: string): Check => ({
      id: `gh:${path}`,
      label: `${path} on GitHub`,
      status: "fail",
      detail: "missing",
    });

    render(
      <EnrollmentSection
        checks={[
          missing("AGENTS.md"),
          missing(".github/workflows/lore-ingest.yml"),
        ]}
        reonboardAction={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(
      screen
        .getAllByRole("button", { name: /PR|Lore setup/ })
        .map((button) => button.textContent),
    ).toEqual(["Open enrolment PR"]);
  });

  it("offers Open enrolment PR in the box for a repo with no onboarding PR, and runs the handler on click", async () => {
    const reonboardAction = vi.fn().mockResolvedValue(undefined);

    render(
      <EnrollmentSection
        checks={[checks[0]]}
        reonboardAction={reonboardAction}
      />,
    );
    screen.getByRole("button", { name: "Open enrolment PR" }).click();

    await vi.waitFor(() => expect(reonboardAction).toHaveBeenCalledTimes(1));
  });

  it("offers Update Lore setup once the onboarding PR has merged, even with every check passing", () => {
    render(
      <EnrollmentSection
        checks={[
          checks[0],
          {
            id: "onboarding-pr",
            label: "Onboarding PR merged",
            status: "pass",
          },
        ]}
        reonboardAction={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Update Lore setup" }),
    ).toBeInTheDocument();
  });

  it("offers neither trigger while the onboarding PR is open, nor without a handler", () => {
    const { unmount } = render(
      <EnrollmentSection
        checks={checks}
        reonboardAction={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(
      screen.queryByRole("button", {
        name: /Open enrolment PR|Update Lore setup/,
      }),
    ).not.toBeInTheDocument();
    unmount();
    render(<EnrollmentSection checks={[checks[0]]} />);

    expect(
      screen.queryByRole("button", { name: "Open enrolment PR" }),
    ).not.toBeInTheDocument();
  });

  it("renders the setup-webhook button, and copy value for a webhook row", () => {
    const setupWebhookAction = vi.fn().mockResolvedValue(undefined);
    const webhookCheck: Check = {
      id: "webhook",
      label: "Webhook delivering",
      status: "warn",
      action: { kind: "setup-webhook", text: "set up" },
      copy: { value: "https://lore/api/events", label: "set this URL" },
    };

    render(
      <EnrollmentSection
        checks={[webhookCheck]}
        setupWebhookAction={setupWebhookAction}
      />,
    );

    expect(screen.getByRole("button", { name: "set up" })).toBeInTheDocument();
    expect(screen.getByText("https://lore/api/events")).toBeInTheDocument();
    expect(screen.getByText("set this URL:")).toBeInTheDocument();
  });

  it("omits the setup-webhook button when no handler is provided", () => {
    const webhookCheck: Check = {
      id: "webhook",
      label: "Webhook delivering",
      status: "warn",
      action: { kind: "setup-webhook", text: "set up" },
    };

    render(<EnrollmentSection checks={[webhookCheck]} />);

    expect(
      screen.queryByRole("button", { name: "set up" }),
    ).not.toBeInTheDocument();
  });

  it("offers Update workflows, with the line saying a pull request will be opened, only when the page hands it the action", () => {
    const offered = render(
      <EnrollmentSection
        checks={checks}
        updateWorkflowsAction={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    const whenOffered = {
      button:
        screen.queryByRole("button", { name: "Update workflows" }) !== null,
      line:
        screen.queryByText(
          "Opens a pull request with the current Lore workflows.",
        ) !== null,
    };

    offered.unmount();
    render(<EnrollmentSection checks={checks} />);

    expect({
      whenOffered,
      whenNot: screen.queryByRole("button", { name: "Update workflows" }),
    }).toEqual({ whenOffered: { button: true, line: true }, whenNot: null });
  });
  it("shows the open workflow pull request as a link under Update workflows, and keeps it once the update was requested", async () => {
    render(
      <EnrollmentSection
        checks={checks}
        updateWorkflowsAction={vi.fn().mockResolvedValue(undefined)}
        workflowUpdateStatus={{
          pull_request: {
            number: 87,
            url: "https://github.com/acme/app/pull/87",
          },
          error: null,
        }}
      />,
    );
    const line = () => ({
      text: screen.getByText(/Workflow update pull request open:/).textContent,
      href: screen.getByRole("link", { name: "#87" }).getAttribute("href"),
    });
    const beforePress = line();

    fireEvent.click(screen.getByRole("button", { name: "Update workflows" }));
    await screen.findByRole("status");

    expect({ beforePress, afterPress: line() }).toEqual({
      beforePress: {
        text: "Workflow update pull request open: #87",
        href: "https://github.com/acme/app/pull/87",
      },
      afterPress: {
        text: "Workflow update pull request open: #87",
        href: "https://github.com/acme/app/pull/87",
      },
    });
  });

  it("shows the error the last workflow update recorded when no pull request is open", () => {
    render(
      <EnrollmentSection
        checks={checks}
        updateWorkflowsAction={vi.fn().mockResolvedValue(undefined)}
        workflowUpdateStatus={{
          pull_request: null,
          error: "GitHub refused the commit (403)",
        }}
      />,
    );

    expect(
      screen.getByText(
        "The last workflow update failed: GitHub refused the commit (403)",
      ),
    ).toBeInTheDocument();
  });

  it("shows no workflow status line when no pull request is open and no error is recorded", () => {
    render(
      <EnrollmentSection
        checks={checks}
        updateWorkflowsAction={vi.fn().mockResolvedValue(undefined)}
        workflowUpdateStatus={{ pull_request: null, error: null }}
      />,
    );

    expect({
      pullRequest: screen.queryByText(/Workflow update pull request open/),
      error: screen.queryByText(/The last workflow update failed/),
    }).toEqual({ pullRequest: null, error: null });
  });
});
