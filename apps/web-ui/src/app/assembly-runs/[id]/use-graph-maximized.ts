// Whether the run graph fills the window (run-viz FR4.1j): Escape restores it, like closing a dialog, and the page under it does not scroll while it is open.
import { useCallback, useEffect, useState } from "react";

export function useGraphMaximized() {
  const [graphMaximized, setGraphMaximized] = useState(false);
  const toggleGraphMaximized = useCallback(
    () => setGraphMaximized((maximized) => !maximized),
    [],
  );
  const restore = useCallback(() => setGraphMaximized(false), []);

  useOpenGraphFrame(graphMaximized ? restore : null);

  return { graphMaximized, toggleGraphMaximized };
}

/** While the graph is open over the page, which `restore` closes and is null otherwise: Escape restores it, and the page does not scroll until it gets its own overflow back. */
function useOpenGraphFrame(restore: (() => void) | null) {
  useEffect(() => {
    if (!restore) {
      return;
    }

    const restoreOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        restore();
      }
    };

    const pageOverflow = document.body.style.overflow;

    document.addEventListener("keydown", restoreOnEscape);
    document.body.style.overflow = "hidden";

    return () => {
      document.removeEventListener("keydown", restoreOnEscape);
      document.body.style.overflow = pageOverflow;
    };
  }, [restore]);
}
