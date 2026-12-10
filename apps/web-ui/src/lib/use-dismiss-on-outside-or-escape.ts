import { useEffect, type RefObject } from "react";

/** Closes on a press outside the container or on Escape; whatever happens inside a dialog is ignored. */
export function useDismissOnOutsideOrEscape(
  containerRef: RefObject<HTMLElement | null>,
  close: () => void,
): void {
  useEffect(() => {
    const { onPress, onKey } = dismissListeners(containerRef, close);

    document.addEventListener("mousedown", onPress);
    document.addEventListener("keydown", onKey);

    return () => {
      document.removeEventListener("mousedown", onPress);
      document.removeEventListener("keydown", onKey);
    };
  }, [containerRef, close]);
}

/** `mousedown` rather than `click`, so the panel is gone before the click lands on what is underneath. */
function dismissListeners(
  containerRef: RefObject<HTMLElement | null>,
  close: () => void,
) {
  const onPress = (event: MouseEvent) => {
    const outside = !containerRef.current?.contains(event.target as Node);

    if (outside && !isInsideDialog(event.target)) {
      close();
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !isInsideDialog(event.target)) {
      close();
    }
  };

  return { onPress, onKey };
}

function isInsideDialog(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("dialog, [role='dialog']") !== null
  );
}
