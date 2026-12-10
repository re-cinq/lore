// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ContextMenu from "./ContextMenu";

afterEach(cleanup);

function renderMenu(onSelect = vi.fn()) {
  render(
    <div>
      <ContextMenu items={[{ label: "Copy as Markdown", onSelect }]}>
        <p>prompt text</p>
      </ContextMenu>
      <button type="button">Elsewhere</button>
    </div>,
  );

  return onSelect;
}

describe("ContextMenu", () => {
  it("shows no menu before a right-click", () => {
    renderMenu();

    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens a menu with Copy as Markdown on right-click and keeps the browser's menu closed", () => {
    renderMenu();

    const nativeMenuAllowed = fireEvent.contextMenu(
      screen.getByText("prompt text"),
    );

    expect({
      nativeMenuAllowed,
      items: screen
        .getAllByRole("menuitem")
        .map((action) => action.textContent),
    }).toEqual({ nativeMenuAllowed: false, items: ["Copy as Markdown"] });
  });

  it("runs Copy as Markdown once and closes the menu when it is picked", () => {
    const onSelect = renderMenu();

    fireEvent.contextMenu(screen.getByText("prompt text"));

    fireEvent.click(screen.getByRole("menuitem"));

    expect({
      picked: onSelect.mock.calls.length,
      menuOpen: screen.queryByRole("menu") !== null,
    }).toEqual({ picked: 1, menuOpen: false });
  });

  it("closes the menu on Escape", () => {
    renderMenu();
    fireEvent.contextMenu(screen.getByText("prompt text"));

    fireEvent.keyDown(document.body, { key: "Escape" });

    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes the menu on a press on Elsewhere and keeps it open on a press on Copy as Markdown", () => {
    renderMenu();
    fireEvent.contextMenu(screen.getByText("prompt text"));

    fireEvent.mouseDown(screen.getByRole("menuitem"));
    const openAfterInsidePress = screen.queryByRole("menu") !== null;

    fireEvent.mouseDown(screen.getByRole("button", { name: "Elsewhere" }));
    const openAfterOutsidePress = screen.queryByRole("menu") !== null;

    expect({ openAfterInsidePress, openAfterOutsidePress }).toEqual({
      openAfterInsidePress: true,
      openAfterOutsidePress: false,
    });
  });
});
