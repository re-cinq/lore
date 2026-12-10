// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import CopyableMarkdown from "./CopyableMarkdown";

const PROMPT =
  "Implement two commands:\n1. a **list** command printing `{id}`;\n2. a **run** command.\nDo not change test behaviour.";

function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);

  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
    writable: true,
  });

  return writeText;
}

function textsOf(container: HTMLElement, selector: string) {
  return Array.from(container.querySelectorAll(selector)).map(
    (element) => element.textContent,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CopyableMarkdown", () => {
  it("renders the two numbered commands as an ordered list with list and run in bold and {id} as code", () => {
    const { container } = render(<CopyableMarkdown markdown={PROMPT} />);

    expect({
      items: container.querySelectorAll("ol li").length,
      bold: textsOf(container, "strong"),
      code: textsOf(container, "code"),
    }).toEqual({ items: 2, bold: ["list", "run"], code: ["{id}"] });
  });

  it("writes the raw markdown to the clipboard on Copy", async () => {
    const writeText = stubClipboard();

    render(<CopyableMarkdown markdown={PROMPT} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(PROMPT));
  });

  it("writes the raw markdown to the clipboard on Copy as Markdown from the right-click menu", async () => {
    const writeText = stubClipboard();
    const { container } = render(<CopyableMarkdown markdown={PROMPT} />);

    fireEvent.contextMenu(container.querySelector("ol") as HTMLElement);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy as Markdown" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(PROMPT));
  });
});
