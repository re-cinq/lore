// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import GitHubMarkdown from "./GitHubMarkdown";

describe("GitHubMarkdown", () => {
  it("strips an injected script element instead of rendering it", () => {
    const md = "before <script>window.hacked = true;</script> after";
    const { container } = render(<GitHubMarkdown markdown={md} />);

    expect({
      script: container.querySelector("script"),
      text: container.textContent?.replace(/\s+/g, " ").trim(),
    }).toEqual({ script: null, text: "before after" });
  });

  it("removes an onerror handler from raw img HTML but keeps the image", () => {
    const md =
      '<img src="docs/logo.png" alt="logo" onerror="window.hacked = true" />';
    const { container } = render(<GitHubMarkdown markdown={md} />);
    const img = container.querySelector("img");

    expect(img).not.toBeNull();
    expect(img?.getAttribute("onerror")).toBeNull();
    expect(img?.getAttribute("alt")).toBe("logo");
  });

  it("strips a javascript: href from a markdown link but keeps the label", () => {
    const md = "[click me](javascript:alert(1))";
    const { container } = render(<GitHubMarkdown markdown={md} />);
    const link = container.querySelector("a");

    expect(link?.textContent).toBe("click me");
    expect(link?.getAttribute("href") ?? "").not.toMatch(/javascript:/i);
  });

  it("strips a javascript: href from a raw HTML anchor", () => {
    const md = '<a href="javascript:alert(1)">raw link</a>';
    const { container } = render(<GitHubMarkdown markdown={md} />);
    const link = container.querySelector("a");

    expect(link?.textContent).toBe("raw link");
    expect(link?.getAttribute("href") ?? "").not.toMatch(/javascript:/i);
  });

  it("drops an injected iframe element entirely", () => {
    const md = '<iframe src="https://evil.example/"></iframe>';
    const { container } = render(<GitHubMarkdown markdown={md} />);

    expect(container.querySelector("iframe")).toBeNull();
  });

  it("renders a GFM task-list checkbox through the sanitizer", () => {
    const md = "- [x] done item\n- [ ] open item";
    const { container } = render(<GitHubMarkdown markdown={md} />);
    const checkboxes = container.querySelectorAll('input[type="checkbox"]');

    expect(checkboxes).toHaveLength(2);
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(true);
  });

  it("drops an injected svg element carrying an onload handler", () => {
    const md = '<svg onload="window.hacked = true"><circle r="9" /></svg>';
    const { container } = render(<GitHubMarkdown markdown={md} />);

    expect(container.querySelector("svg")).toBeNull();
  });
});
