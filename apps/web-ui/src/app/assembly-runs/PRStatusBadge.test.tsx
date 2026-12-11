// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import PRStatusBadge from "./PRStatusBadge";

describe("PRStatusBadge", () => {
  it("renders nothing when status is null", () => {
    const { container } = render(<PRStatusBadge status={null} />);

    expect(container.textContent).toBe("");
  });

  it("renders nothing when status is an empty string", () => {
    const { container } = render(<PRStatusBadge status="" />);

    expect(container.textContent).toBe("");
  });

  it("draws each pull request state as a status pill in its tone: open blue, approved and merged green, failing red, changes asked amber, draft and closed grey", () => {
    const statuses = [
      "open",
      "approved",
      "merged",
      "checks-failing",
      "changes-requested",
      "draft",
      "closed",
      "totally-unknown",
    ];
    const { container } = render(
      <>
        {statuses.map((status) => (
          <PRStatusBadge key={status} status={status} />
        ))}
      </>,
    );

    expect(
      [...container.children].map((pill) => ({
        label: pill.textContent,
        tone: /_(ok|warn|err|running|waiting|idle)_/.exec(pill.className)?.[1],
      })),
    ).toEqual([
      { label: "Open", tone: "running" },
      { label: "Approved", tone: "ok" },
      { label: "Merged", tone: "ok" },
      { label: "Checks failing", tone: "err" },
      { label: "Changes requested", tone: "warn" },
      { label: "Draft", tone: "idle" },
      { label: "Closed", tone: "idle" },
      { label: "Totally unknown", tone: "idle" },
    ]);
  });
});
