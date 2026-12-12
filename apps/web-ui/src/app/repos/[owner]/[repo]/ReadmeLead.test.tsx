// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import ReadmeLead from "./ReadmeLead";

const rawBaseUrl = "https://raw.githubusercontent.com/re-cinq/floor/main/";
const htmlUrl = "https://github.com/re-cinq/floor/blob/main/";

describe("ReadmeLead", () => {
  it("renders the README's first paragraph as HTML, its links resolved against the repository, and no picture", () => {
    const markdown =
      "# floor\n\n![logo](docs/logo.png)\n\nA **workflow** engine for [agents](docs/agents.md). ![diagram](d.png)\n\n## Install";
    const { container } = render(
      <ReadmeLead
        markdown={markdown}
        rawBaseUrl={rawBaseUrl}
        htmlUrl={htmlUrl}
      />,
    );

    expect({
      text: container.textContent?.trim(),
      bold: container.querySelector("strong")?.textContent,
      link: container.querySelector("a")?.getAttribute("href"),
      heading: container.querySelector("h1"),
      picture: container.querySelector("img"),
    }).toEqual({
      text: "A workflow engine for agents.",
      bold: "workflow",
      link: "https://github.com/re-cinq/floor/blob/main/docs/agents.md",
      heading: null,
      picture: null,
    });
  });

  it("renders nothing for a README with no paragraph of text", () => {
    const { container } = render(
      <ReadmeLead
        markdown={"# floor\n\n![logo](docs/logo.png)"}
        rawBaseUrl={rawBaseUrl}
        htmlUrl={htmlUrl}
      />,
    );

    expect(container.innerHTML).toBe("");
  });

  it("drops a script and an iframe written inside the first paragraph and keeps its bold text", () => {
    const { container } = render(
      <ReadmeLead
        markdown={
          "# floor\n\nA <b>workflow</b> engine.<script>alert(1)</script><iframe src='https://evil.example'></iframe>"
        }
        rawBaseUrl={rawBaseUrl}
        htmlUrl={htmlUrl}
      />,
    );

    expect({
      bold: container.querySelector("b")?.textContent,
      script: container.querySelector("script"),
      iframe: container.querySelector("iframe"),
    }).toEqual({ bold: "workflow", script: null, iframe: null });
  });
});
