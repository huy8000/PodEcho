import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";

export interface SelectOption {
  value: string;
  label: string;
  hint?: string;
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
}: SelectMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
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
    <div ref={rootRef} className={`relative min-w-0 max-w-full ${className}`}>
      <button
        type="button"
        disabled={disabled || options.length === 0}
        onClick={() => setOpen((v) => !v)}
        title={activeOption ? activeOption.label : title}
        className={`flex min-w-0 items-center justify-between gap-1.5 text-left text-[var(--text-primary)] transition outline-none disabled:cursor-not-allowed disabled:opacity-50 ${triggerClass}`}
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
          className={`glass-panel scroller absolute top-full z-50 mt-1.5 max-h-64 min-w-[180px] max-w-[290px] overflow-y-auto rounded-xl border border-[var(--border-strong)] p-1 ${
            align === "right" ? "right-0" : "left-0"
          }`}
        >
          {options.map((opt) => {
            const selected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                title={opt.label}
                onClick={() => {
                  setOpen(false);
                  if (opt.value !== value) {
                    onChange(opt.value);
                  }
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                  selected
                    ? "bg-[var(--bg-selected)] font-medium text-[var(--text-accent)]"
                    : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span className="min-w-0 flex-1 truncate">{opt.label}</span>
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
