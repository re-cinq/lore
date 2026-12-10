"use client";

import {
  useCallback,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useDismissOnOutsideOrEscape } from "@/lib/use-dismiss-on-outside-or-escape";
import styles from "./ActionMenu.module.scss";

interface ActionMenuProps {
  label: string;
  children: ReactNode;
}

/** A button of three dots that opens a small panel of actions. A confirm popup an action opens lives inside the panel, so presses and Escape that land in it leave the menu open. */
export default function ActionMenu({ label, children }: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);

  return (
    <div className={styles.wrap} ref={wrapRef}>
      <MenuTrigger
        label={label}
        open={open}
        onToggle={() => setOpen((wasOpen) => !wasOpen)}
      />
      {open && (
        <MenuPanel wrapRef={wrapRef} close={close}>
          {children}
        </MenuPanel>
      )}
    </div>
  );
}

interface MenuTriggerProps {
  label: string;
  open: boolean;
  onToggle: () => void;
}

function MenuTrigger({ label, open, onToggle }: MenuTriggerProps) {
  return (
    <button
      type="button"
      className={styles.trigger}
      aria-haspopup="true"
      aria-expanded={open}
      aria-label={label}
      onClick={onToggle}
    >
      <ThreeDots />
    </button>
  );
}

function ThreeDots() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="3" cy="8" r="1.5" fill="currentColor" />
      <circle cx="8" cy="8" r="1.5" fill="currentColor" />
      <circle cx="13" cy="8" r="1.5" fill="currentColor" />
    </svg>
  );
}

interface MenuPanelProps {
  wrapRef: RefObject<HTMLDivElement | null>;
  close: () => void;
  children: ReactNode;
}

/** Mounted only while the menu is open, so its listeners exist only then. */
function MenuPanel({ wrapRef, close, children }: MenuPanelProps) {
  useDismissOnOutsideOrEscape(wrapRef, close);

  return <div className={styles.panel}>{children}</div>;
}
