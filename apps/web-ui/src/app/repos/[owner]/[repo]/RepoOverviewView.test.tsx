// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import RepoOverviewView, { type RecentTask } from "./RepoOverviewView";
import { type RepoEvent } from "./events/pagination";
import { type Check } from "@/lib/enrollment";

vi.mock("@/components/Icon", () => ({ default: () => null }));

const action = vi.fn();

const checks: Check[] = [
  { id: "onboarded", label: "Onboarded", status: "pass", detail: "today" },
  {
    id: "ingest-workflow",
    label: "Ingest workflow",
    status: "fail",
  },
  {
    id: "webhook",
    label: "GitHub webhook → Lore",
    status: "warn",
    detail: "last delivery 401 — secret mismatch; re-set up",
    action: { kind: "setup-webhook", text: "set up" },
    copy: {
      value: "https://lore-events.gcp.re-cinq.com/api/events",
      label: "set this URL",
    },
  },
];

const task = (over: Partial<RecentTask>): RecentTask => ({
  id: "1",
  description: "Implement the widget",
  status: "completed",
  pr_url: "https://github.com/re-cinq/lore/pull/7",
  created_at: "2026-06-01T10:00:00.000Z",
  ...over,
});

const event = (over: Partial<RepoEvent>): RepoEvent => ({
  id: "1",
  event_name: "github.pull_request.opened",
  source: "github",
  params: { repo: "re-cinq/lore" },
  status: "done",
  captured_at: "2026-06-01T10:00:00.000Z",
  ...over,
});

const baseProps = {
  owner: "re-cinq",
  repo: "lore",
  enrollmentChecks: checks,
  trustLevel: "implementation",
  tasksWeek: 0,
  chunkCount: 0,
  conventionFiles: [] as string[],
  recentTasks: [] as RecentTask[],
  latestEvents: [] as RepoEvent[],
  reonboardAction: action,
  setupWebhookAction: action,
};

describe("RepoOverviewView", () => {
  it("heads its sections Enrollment, Recent tasks, Context files and Latest events, with no README box", () => {
    render(<RepoOverviewView {...baseProps} />);

    expect(
      screen.getAllByRole("heading").map((heading) => heading.textContent),
    ).toEqual(["Enrollment", "Recent tasks", "Context files", "Latest events"]);
  });

  it("renders the enrollment section and wires the one enrolment trigger + the webhook action button", () => {
    render(<RepoOverviewView {...baseProps} />);
    expect(
      screen.getByRole("heading", { level: 3, name: "Enrollment" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Open enrolment PR" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "set up" })).toBeInTheDocument();
    expect(
      screen.getByText("https://lore-events.gcp.re-cinq.com/api/events"),
    ).toBeInTheDocument();
  });

  it("shows trust level full and 12 tasks this week on the activity card, linked to settings", () => {
    render(
      <RepoOverviewView {...baseProps} trustLevel="full" tasksWeek={12} />,
    );
    const card = screen.getByRole("region", { name: "Activity" });

    expect(within(card).getByText("full")).toBeInTheDocument();
    expect(within(card).getByText("12")).toBeInTheDocument();
    expect(
      within(card).getByRole("link", { name: "configure →" }),
    ).toHaveAttribute("href", "/repos/re-cinq/lore/settings");
  });

  it("renders a row per recent task with a PR link and a pipeline link", () => {
    render(
      <RepoOverviewView
        {...baseProps}
        recentTasks={[
          task({
            id: "1",
            description: "Implement the widget",
            status: "completed",
          }),
          task({
            id: "2",
            description: "Fix the gadget",
            status: "running",
            pr_url: null,
          }),
        ]}
      />,
    );
    expect(
      screen.getByRole("link", { name: "Implement the widget" }),
    ).toHaveAttribute("href", "/assembly-runs/1");
    expect(screen.getByRole("link", { name: "PR #7" })).toHaveAttribute(
      "href",
      "https://github.com/re-cinq/lore/pull/7",
    );
    expect(screen.queryByText("—")).not.toBeInTheDocument();
  });

  it("draws each task's status as a status pill, green for completed and blue for running", () => {
    render(
      <RepoOverviewView
        {...baseProps}
        recentTasks={[
          task({ id: "1", status: "completed" }),
          task({ id: "2", status: "running" }),
        ]}
      />,
    );

    expect({
      completed: screen.getByText("Completed").className,
      running: screen.getByText("Running").className,
    }).toEqual({
      completed: expect.stringMatching(/_ok_/),
      running: expect.stringMatching(/_running_/),
    });
  });

  it("keeps a long description whole for the stylesheet to clamp, with the full text on hover", () => {
    const long =
      "Prove rollback keeps identity-token workflows ingesting ".repeat(3);

    render(
      <RepoOverviewView
        {...baseProps}
        recentTasks={[task({ description: long })]}
      />,
    );
    const title = screen.getByRole("link", { name: long.trim() });

    expect({
      text: title.textContent,
      hover: title.getAttribute("title"),
    }).toEqual({ text: long, hover: long });
  });

  it("says a task started 48 minutes ago, with its exact time on hover", () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T10:48:00.000Z") });
    render(
      <RepoOverviewView
        {...baseProps}
        recentTasks={[task({ created_at: "2026-06-01T10:00:00.000Z" })]}
      />,
    );
    vi.useRealTimers();
    const when = screen.getByText("48 minutes ago");

    expect({
      tag: when.tagName,
      dateTime: when.getAttribute("datetime"),
      hover: when.getAttribute("title"),
    }).toEqual({
      tag: "TIME",
      dateTime: "2026-06-01T10:00:00.000Z",
      hover: new Date("2026-06-01T10:00:00.000Z").toLocaleString(),
    });
  });

  it("shows No tasks yet and links All runs to the run list filtered to re-cinq/lore when there are no tasks", () => {
    render(<RepoOverviewView {...baseProps} recentTasks={[]} />);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByText("No tasks yet.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Create one" })).toBeNull();
    expect(screen.getByRole("link", { name: "All runs →" })).toHaveAttribute(
      "href",
      "/assembly-runs?repo=re-cinq/lore",
    );
  });

  it("holds No tasks yet and No events yet in empty-state blocks, not status regions, when both lists are empty", () => {
    render(
      <RepoOverviewView {...baseProps} recentTasks={[]} latestEvents={[]} />,
    );

    expect({
      tasksEmptyState:
        screen.getByText("No tasks yet.").closest(".empty-state") !== null,
      eventsEmptyState:
        screen.getByText("No events yet.").closest(".empty-state") !== null,
      statusRegions: screen.queryAllByRole("status").length,
    }).toEqual({
      tasksEmptyState: true,
      eventsEmptyState: true,
      statusRegions: 0,
    });
  });

  it("renders a row per latest event with a status badge and a Show all link", () => {
    render(
      <RepoOverviewView
        {...baseProps}
        latestEvents={[
          event({
            id: "1",
            event_name: "github.pull_request.opened",
            source: "github",
            status: "done",
          }),
          event({
            id: "2",
            event_name: "internal.ingest.spec_trace",
            source: "internal",
            status: "pending",
          }),
        ]}
      />,
    );
    expect(screen.getByText("github.pull_request.opened")).toBeInTheDocument();
    expect(screen.getByText("internal.ingest.spec_trace")).toBeInTheDocument();
    expect(screen.getByText("Done").className).toMatch(/_ok_/);
    expect(screen.getByRole("link", { name: "Show all →" })).toHaveAttribute(
      "href",
      "/repos/re-cinq/lore/events",
    );
  });

  it("shows the empty-events state with a Show all link when there are no events", () => {
    render(<RepoOverviewView {...baseProps} latestEvents={[]} />);
    expect(screen.getByText("No events yet.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Show all →" })).toHaveAttribute(
      "href",
      "/repos/re-cinq/lore/events",
    );
  });

  it("lists the ingested convention files and the indexed chunk count", () => {
    render(
      <RepoOverviewView
        {...baseProps}
        chunkCount={12480}
        conventionFiles={["CLAUDE.md", "AGENTS.md"]}
      />,
    );
    expect(screen.getByText("CLAUDE.md")).toBeInTheDocument();
    expect(screen.getByText((12480).toLocaleString())).toBeInTheDocument();
  });

  it("links each convention file to its page on the Context tab and says what the file is for", () => {
    render(
      <RepoOverviewView
        {...baseProps}
        conventionFiles={["CLAUDE.md", ".claude/rules/db.md"]}
      />,
    );
    const rows = screen
      .getAllByRole("listitem")
      .filter((row) => within(row).queryByRole("link", { name: /\.md$/ }));

    expect(
      rows.map((row) => ({
        href: within(row).getByRole("link").getAttribute("href"),
        text: row.textContent,
      })),
    ).toEqual([
      {
        href: "/repos/re-cinq/lore/context/CLAUDE.md",
        text: "CLAUDE.mdInstructions every agent reads first",
      },
      {
        href: "/repos/re-cinq/lore/context/.claude%2Frules%2Fdb.md",
        text: ".claude/rules/db.mdRule, added when a task matches it",
      },
    ]);
  });

  it("says so when no convention files are ingested", () => {
    render(<RepoOverviewView {...baseProps} />);
    expect(
      screen.getByText("No convention files ingested yet."),
    ).toBeInTheDocument();
  });
});
