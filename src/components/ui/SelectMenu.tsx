import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Check, ChevronDown } from "lucide-react";

export interface SelectOption {
  value: string;
  label: string;
  fontFamily?: string;
  hint?: string;
  disabled?: boolean;
}

interface SelectMenuProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  icon?: ReactNode;
  variant?: "full" | "pill" | "compact";
  align?: "left" | "right";
  className?: string;
  title?: string;
  disabled?: boolean;
  ariaLabel?: string;
  menuBoundary?: RefObject<HTMLElement | null>;
}

const BOUNDED_MENU_MAX_HEIGHT = 224;

function scrollOptionIntoMenu(menu: HTMLElement, option: HTMLElement) {
  const menuRect = menu.getBoundingClientRect();
  const optionRect = option.getBoundingClientRect();
  const viewTop = menuRect.top + menu.clientTop;
  const viewBottom = viewTop + menu.clientHeight;
  if (optionRect.top < viewTop) {
    menu.scrollTop -= viewTop - optionRect.top;
  } else if (optionRect.bottom > viewBottom) {
    menu.scrollTop += optionRect.bottom - viewBottom;
  }
}

export function SelectMenu({
  value,
  options,
  onChange,
  placeholder = "请选择",
  icon,
  variant = "full",
  align = "left",
  className = "",
  title,
  disabled = false,
  ariaLabel,
  menuBoundary,
}: SelectMenuProps) {
  const [open, setOpen] = useState(false);
  const [menuBounds, setMenuBounds] = useState({
    above: false,
    maxHeight: BOUNDED_MENU_MAX_HEIGHT,
  });
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useLayoutEffect(() => {
    const boundary = menuBoundary?.current;
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!open || !boundary || !trigger || !menu) return;

    const updateMenuBounds = () => {
      const anchor = trigger.getBoundingClientRect();
      const limits = boundary.getBoundingClientRect();
      if (anchor.bottom <= limits.top || anchor.top >= limits.bottom) {
        setOpen(false);
        return;
      }
      // Leave room for the gap next to the trigger and a margin at the pane edge.
      const inset = 18;
      const below =
        Math.min(limits.bottom, window.innerHeight) - anchor.bottom - inset;
      const above = anchor.top - Math.max(limits.top, 0) - inset;
      const desiredHeight = Math.min(
        BOUNDED_MENU_MAX_HEIGHT,
        menu.scrollHeight + 2,
      );
      const openAbove = below < desiredHeight && above > below;
      setMenuBounds({
        above: openAbove,
        maxHeight: Math.max(
          0,
          Math.min(BOUNDED_MENU_MAX_HEIGHT, openAbove ? above : below),
        ),
      });
    };
    updateMenuBounds();
    boundary.addEventListener("scroll", updateMenuBounds);
    window.addEventListener("resize", updateMenuBounds);
    return () => {
      boundary.removeEventListener("scroll", updateMenuBounds);
      window.removeEventListener("resize", updateMenuBounds);
    };
  }, [open, menuBoundary, options.length]);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!open || !menuBoundary || !menu) return;
    const focused = menu.querySelector<HTMLButtonElement>("button:focus");
    const option =
      focused ??
      menu.querySelector<HTMLButtonElement>(
        'button[aria-selected="true"]:not(:disabled)',
      ) ?? menu.querySelector<HTMLButtonElement>("button:not(:disabled)");
    if (!option) return;
    if (!focused) option.focus({ preventScroll: true });
    scrollOptionIntoMenu(menu, option);
  }, [open, menuBoundary, menuBounds.maxHeight]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const activeOption = options.find((o) => o.value === value);

  const triggerClass =
    variant === "pill"
      ? "h-7 max-w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-window)] px-2.5 text-xs hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
      : variant === "compact"
        ? "h-7 w-full max-w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs hover:border-[var(--border-strong)]"
        : "h-7 w-full max-w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs hover:border-[var(--border-strong)]";

  return (
    <div
      ref={rootRef}
      className={`relative min-w-0 max-w-full ${className}`}
      onBlur={(event) => {
        if (
          menuBoundary &&
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          setOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (!menuBoundary) return;
        if (open && (event.key === "Escape" || event.key === "Tab")) {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
          }
          triggerRef.current?.focus({ preventScroll: true });
          setOpen(false);
          return;
        }

        const navigation = ["ArrowDown", "ArrowUp", "Home", "End"];
        if (!navigation.includes(event.key)) return;
        if (!open) {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          setOpen(true);
          return;
        }

        event.preventDefault();
        const menu = menuRef.current;
        const items = Array.from(
          menu?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [],
        );
        if (!menu || items.length === 0) return;
        const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement);
        let nextIndex = activeIndex;
        if (event.key === "Home") {
          nextIndex = 0;
        } else if (event.key === "End") {
          nextIndex = items.length - 1;
        } else if (event.key === "ArrowDown") {
          nextIndex = activeIndex === -1 ? 0 : Math.min(activeIndex + 1, items.length - 1);
        } else if (event.key === "ArrowUp") {
          nextIndex = activeIndex === -1 ? items.length - 1 : Math.max(activeIndex - 1, 0);
        }
        const nextItem = items[nextIndex];
        if (!nextItem || nextItem === document.activeElement) return;
        nextItem.focus({ preventScroll: true });
        scrollOptionIntoMenu(menu, nextItem);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel ? `${ariaLabel}: ${activeOption?.label ?? placeholder}` : undefined}
        aria-expanded={open}
        aria-haspopup={menuBoundary ? "listbox" : undefined}
        aria-controls={open ? menuId : undefined}
        disabled={disabled || options.length === 0}
        onClick={() => setOpen((v) => !v)}
        title={activeOption ? activeOption.label : title}
        className={`flex min-w-0 items-center justify-between gap-1.5 text-left text-[var(--text-primary)] transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--text-accent)]/45 disabled:cursor-not-allowed disabled:opacity-50 ${triggerClass}`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {icon && (
            <span className="shrink-0 text-[var(--text-muted)]">{icon}</span>
          )}
          <span className="truncate font-medium">
            {activeOption ? activeOption.label : placeholder}
          </span>
        </span>
        <ChevronDown
          className={`h-3 w-3 shrink-0 text-[var(--text-muted)] transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && options.length > 0 && (
        <div
          ref={menuRef}
          id={menuId}
          role={menuBoundary ? "listbox" : undefined}
          aria-label={menuBoundary ? ariaLabel : undefined}
          style={menuBoundary ? { maxHeight: menuBounds.maxHeight } : undefined}
          className={`glass-panel scroller absolute z-50 max-h-64 min-w-[180px] max-w-[290px] overflow-y-auto rounded-xl border border-[var(--border-strong)] p-1 ${
            menuBoundary && menuBounds.above ? "bottom-full mb-1.5" : "top-full mt-1.5"
          } ${
            align === "right" ? "right-0" : "left-0"
          }`}
        >
          {options.map((opt) => {
            const selected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role={menuBoundary ? "option" : undefined}
                aria-selected={menuBoundary ? selected : undefined}
                tabIndex={menuBoundary ? -1 : undefined}
                disabled={opt.disabled}
                title={opt.label}
                onClick={() => {
                  if (menuBoundary) triggerRef.current?.focus({ preventScroll: true });
                  setOpen(false);
                  if (opt.value !== value) {
                    onChange(opt.value);
                  }
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs outline-none transition focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--text-accent)] disabled:opacity-50 ${
                  selected
                    ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                    : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span
                  className="min-w-0 flex-1 truncate"
                  style={opt.fontFamily ? { fontFamily: opt.fontFamily } : undefined}
                >
                  {opt.label}
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {opt.hint && (
                    <span className="text-[10px] text-[var(--text-muted)]">
                      {opt.hint}
                    </span>
                  )}
                  {selected && <Check className="h-3 w-3 shrink-0" />}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
