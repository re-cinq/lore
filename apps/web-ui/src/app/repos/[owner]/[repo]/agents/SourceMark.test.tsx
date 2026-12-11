// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import SourceMark, { type AgentSource } from "./SourceMark";

const reviewerFile = {
  repo: "acme/widgets",
  path: ".lore/agents/reviewer.md",
  commit: "9a7b72d1e0f4c5b6a7d8e9f0a1b2c3d4e5f60718",
  url: "https://github.com/acme/widgets/blob/9a7b72d/.lore/agents/reviewer.md",
};

describe("SourceMark", () => {
  it.each([
    ["lore", "Lore"],
    ["organisation-pack", "organisation pack"],
    ["organisation", "organisation"],
    ["repository", "repository"],
  ] as const)("labels the %s layer %s", (layer, label) => {
    const { container } = render(<SourceMark source={{ layer, file: null }} />);

    expect(container.textContent).toEqual(label);
  });

  it("links a repository file at its url, titled with its path and the commit's first 7 characters", () => {
    const source: AgentSource = { layer: "repository", file: reviewerFile };
    const { getByRole } = render(<SourceMark source={source} />);
    const link = getByRole("link", { name: "repository" });

    expect({
      href: link.getAttribute("href"),
      title: link.getAttribute("title"),
    }).toEqual({
      href: reviewerFile.url,
      title: ".lore/agents/reviewer.md at 9a7b72d",
    });
  });

  it("renders plain text without a link when the layer has no file", () => {
    const { container } = render(
      <SourceMark source={{ layer: "lore", file: null }} />,
    );

    expect(container.querySelectorAll("a")).toHaveLength(0);
  });

  it("renders nothing for an undefined source", () => {
    const { container } = render(<SourceMark source={undefined} />);

    expect(container.innerHTML).toEqual("");
  });
});
