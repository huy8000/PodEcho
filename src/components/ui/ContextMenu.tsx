import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export type ContextMenuItem =
  | {
      type?: "item";
      key: string;
      label: string;
      icon?: ReactNode;
      danger?: boolean;
      disabled?: boolean;
      onClick: () => void;
    }
  | {
      type: "divider";
      key: string;
    };

interface ContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

export function ContextMenu({
  open,
  x,
  y,
  items,
  onClose,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    const onDismiss = () => onClose();

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onDismiss, true);
    window.addEventListener("wheel", onDismiss, { capture: true, passive: true });
    window.addEventListener("blur", onDismiss);

    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onDismiss, true);
      window.removeEventListener("wheel", onDismiss, true);
      window.removeEventListener("blur", onDismiss);
    };
  }, [open, onClose]);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;

    if (!open) {
      try {
        if (el.matches(":popover-open")) el.hidePopover();
      } catch {
        // ignore
      }
      return;
    }

    try {
      if (!el.matches(":popover-open")) el.showPopover();
    } catch {
      // ignore fallback
    }

    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const margin = 8;

    const left = Math.max(margin, Math.min(x, window.innerWidth - w - margin));
    const top = Math.max(margin, Math.min(y, window.innerHeight - h - margin));
    setPos({ left, top });
  }, [open, x, y, items.length]);

  if (!open) {
    return (
      <div
        ref={menuRef}
        popover="manual"
        aria-hidden="true"
        className="context-menu pointer-events-none fixed"
      />
    );
  }

  return (
    <div
      ref={menuRef}
      popover="manual"
      role="menu"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      className="context-menu fixed z-[9998]"
    >
      <div className="glass-panel min-w-[216px] rounded-xl border border-[var(--border-strong)] p-1.5 text-xs">
        {items.map((item) => {
          if (item.type === "divider") {
            return (
              <div
                key={item.key}
                className="my-1 border-t border-[var(--border-subtle)]"
              />
            );
          }
          return (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                onClose();
                item.onClick();
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition disabled:cursor-not-allowed disabled:opacity-40 ${
                item.danger
                  ? "text-[var(--status-danger)] hover:bg-[var(--bg-log-error)] disabled:hover:bg-transparent"
                  : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:hover:bg-transparent"
              }`}
            >
              {item.icon && (
                <span className="shrink-0 opacity-80">{item.icon}</span>
              )}
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
