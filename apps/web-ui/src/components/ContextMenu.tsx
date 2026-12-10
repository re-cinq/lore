"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useDismissOnOutsideOrEscape } from "@/lib/use-dismiss-on-outside-or-escape";
import styles from "./ContextMenu.module.scss";

export interface ContextMenuItem {
  label: string;
  onSelect: () => void;
}

interface ContextMenuProps {
  items: ContextMenuItem[];
  children: ReactNode;
}

interface MenuPoint {
  x: number;
  y: number;
}

interface MenuPanelProps {
  actions: ContextMenuItem[];
  point: MenuPoint;
  onClose: () => void;
}

interface MenuActionProps {
  action: ContextMenuItem;
  onClose: () => void;
}

/** Wraps content so a right-click opens a menu of actions at the pointer. */
export default function ContextMenu({
  items: actions,
  children,
}: ContextMenuProps) {
  const [point, setPoint] = useState<MenuPoint | null>(null);
  const close = useCallback(() => setPoint(null), []);

  function openAtPointer(event: MouseEvent) {
    event.preventDefault();
    setPoint({ x: event.clientX, y: event.clientY });
  }

  return (
    <div onContextMenu={openAtPointer}>
      {children}
      {point && <MenuPanel actions={actions} point={point} onClose={close} />}
    </div>
  );
}

function MenuPanel({ actions, point, onClose }: MenuPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  useDismissOnOutsideOrEscape(panelRef, onClose);
  useEffect(() => {
    const panel = panelRef.current;

    panel?.style.setProperty("--menu-x", `${point.x}px`);
    panel?.style.setProperty("--menu-y", `${point.y}px`);
  }, [point]);

  return (
    <div role="menu" className={styles.panel} ref={panelRef}>
      {actions.map((action) => (
        <MenuAction key={action.label} action={action} onClose={onClose} />
      ))}
    </div>
  );
}

function MenuAction({ action, onClose }: MenuActionProps) {
  function pick() {
    action.onSelect();
    onClose();
  }

  return (
    <button
      type="button"
      role="menuitem"
      className={styles.item}
      onClick={pick}
    >
      {action.label}
    </button>
  );
}
