import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface TooltipState {
  text: string;
  rect: DOMRect;
}

export function HoverTooltip() {
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: -9999,
    top: -9999,
  });

  const tipRef = useRef<HTMLDivElement>(null);
  const activeTargetRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const hideAll = () => {
      clearTimer();
      activeTargetRef.current = null;
      setTooltip(null);
    };

    const onMouseOver = (e: MouseEvent) => {
      const origin = e.target as HTMLElement | null;
      if (!origin) return;
      const target = origin.closest<HTMLElement>("[title], [data-tooltip]");
      if (!target) {
        hideAll();
        return;
      }

      // 将原生 title 转为 data-tooltip，既阻止 WKWebView 原生冲突，又能响应 React 动态更新的 title
      if (target.hasAttribute("title")) {
        const raw = target.getAttribute("title") ?? "";
        if (raw) {
          target.setAttribute("data-tooltip", raw);
        } else {
          target.removeAttribute("data-tooltip");
        }
        target.removeAttribute("title");
      }

      const text = target.getAttribute("data-tooltip")?.trim() ?? "";
      if (!text) {
        hideAll();
        return;
      }

      const visibleText = target.textContent?.trim() ?? "";
      if (text === visibleText) {
        let isOverflowing = target.scrollWidth > target.clientWidth + 1;
        if (!isOverflowing) {
          const truncatedChild = target.querySelector<HTMLElement>(".truncate");
          if (
            truncatedChild &&
            truncatedChild.scrollWidth > truncatedChild.clientWidth + 1
          ) {
            isOverflowing = true;
          }
        }
        if (!isOverflowing) {
          hideAll();
          return;
        }
      }

      if (activeTargetRef.current === target) return;

      clearTimer();
      activeTargetRef.current = target;
      setTooltip(null);

      timerRef.current = window.setTimeout(() => {
        if (activeTargetRef.current !== target || !target.isConnected) return;
        setTooltip({
          text,
          rect: target.getBoundingClientRect(),
        });
      }, 260);
    };

    const onMouseOut = (e: MouseEvent) => {
      const current = activeTargetRef.current;
      if (!current) return;
      const related = e.relatedTarget as Node | null;
      if (related && current.contains(related)) return;
      const origin = e.target as HTMLElement | null;
      const closestTarget = origin?.closest<HTMLElement>("[data-tooltip], [title]");
      if (closestTarget === current || !related) {
        hideAll();
      }
    };

    document.addEventListener("mouseover", onMouseOver, true);
    document.addEventListener("mouseout", onMouseOut, true);
    document.addEventListener("pointerdown", hideAll, true);
    document.addEventListener("scroll", hideAll, true);
    document.addEventListener("wheel", hideAll, { capture: true, passive: true });
    document.addEventListener("keydown", hideAll, true);
    window.addEventListener("blur", hideAll);

    return () => {
      clearTimer();
      document.removeEventListener("mouseover", onMouseOver, true);
      document.removeEventListener("mouseout", onMouseOut, true);
      document.removeEventListener("pointerdown", hideAll, true);
      document.removeEventListener("scroll", hideAll, true);
      document.removeEventListener("wheel", hideAll, true);
      document.removeEventListener("keydown", hideAll, true);
      window.removeEventListener("blur", hideAll);
    };
  }, []);

  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el) return;

    if (!tooltip) {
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
      // ignore fallback to fixed positioning
    }

    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const margin = 10;
    const gap = 8;

    let left = tooltip.rect.left + tooltip.rect.width / 2 - w / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));

    let top = tooltip.rect.bottom + gap;
    if (top + h > window.innerHeight - margin) {
      top = Math.max(margin, tooltip.rect.top - h - gap);
    }

    setPos({ left: Math.round(left), top: Math.round(top) });
  }, [tooltip]);

  if (!tooltip) {
    return (
      <div
        ref={tipRef}
        popover="manual"
        aria-hidden="true"
        className="hover-tooltip pointer-events-none fixed"
      />
    );
  }

  return (
    <div
      ref={tipRef}
      popover="manual"
      role="tooltip"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      className="hover-tooltip pointer-events-none fixed z-[9999]"
    >
      <div className="max-w-[440px] break-words rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-medium leading-snug text-[var(--text-primary)] shadow-lg">
        {tooltip.text}
      </div>
    </div>
  );
}
