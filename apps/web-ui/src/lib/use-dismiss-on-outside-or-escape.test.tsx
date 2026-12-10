// @vitest-environment jsdom
import { useRef, useState } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { useDismissOnOutsideOrEscape } from "./use-dismiss-on-outside-or-escape";

function Panel() {
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(true);

  useDismissOnOutsideOrEscape(panelRef, () => setOpen(false));

  return (
    <div>
      <output>{String(open)}</output>
      <div ref={panelRef}>
        <div role="dialog">
          <button type="button">Inside dialog</button>
        </div>
      </div>
    </div>
  );
}

function pressEscapeOn(target: Element) {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
}

describe("useDismissOnOutsideOrEscape", () => {
  it("leaves the panel open on Escape pressed inside a dialog and closes it on Escape pressed on the page", () => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.body.appendChild(document.createElement("div"));

    act(() => createRoot(host).render(<Panel />));
    const state = () => host.querySelector("output")?.textContent === "true";

    pressEscapeOn(host.querySelector("button") as Element);
    const openAfterDialogEscape = state();

    pressEscapeOn(document.body);
    const openAfterPageEscape = state();

    expect({ openAfterDialogEscape, openAfterPageEscape }).toEqual({
      openAfterDialogEscape: true,
      openAfterPageEscape: false,
    });
  });
});
