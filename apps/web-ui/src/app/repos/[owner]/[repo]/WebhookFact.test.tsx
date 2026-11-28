// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import WebhookFact from "./WebhookFact";

describe("WebhookFact", () => {
  it("says no webhook from GitHub yet and links the recent deliveries when none arrived", () => {
    const { container } = render(
      <WebhookFact
        lastWebhookAt={null}
        deliveriesHref="https://github.com/settings/apps/lore/advanced"
        now={new Date("2026-11-28T00:00:00Z")}
      />,
    );

    expect({
      text: container.textContent,
      href: screen.getByRole("link").getAttribute("href"),
    }).toEqual({
      text: "No webhook from GitHub yet · recent deliveries",
      href: "https://github.com/settings/apps/lore/advanced",
    });
  });

  it("says the last webhook from GitHub arrived 3 hours ago", () => {
    const { container } = render(
      <WebhookFact
        lastWebhookAt="2026-11-27T21:00:00Z"
        deliveriesHref="https://github.com/settings/apps/lore/advanced"
        now={new Date("2026-11-28T00:00:00Z")}
      />,
    );

    expect(container.textContent).toBe(
      "Last webhook from GitHub: 3 hours ago · recent deliveries",
    );
  });
});
