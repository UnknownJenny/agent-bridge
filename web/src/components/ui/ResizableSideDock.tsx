"use client";

import React, { useEffect, useRef, useState } from "react";

export interface ResizableSideDockContext {
  floating: boolean;
  isDesktop: boolean;
  toggleFloating: () => void;
  onHeaderPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  draggedRef: React.MutableRefObject<boolean>;
}

interface ResizableSideDockProps {
  open: boolean;
  storageKey: string;
  desktopWidth: number;
  resizing?: boolean;
  onStartResize?: (clientX: number) => void;
  onResetWidth?: () => void;
  onClose: () => void;
  allowFloat?: boolean;
  ariaLabel?: string;
  children: (ctx: ResizableSideDockContext) => React.ReactNode;
}

/**
 * Unified docked-split + detachable floating window container for all right-side panels
 * (Git Diff / Files, Side Threads, etc.):
 * - Docked: crisp left-edge drag-resize splitter (double-click resets width)
 * - Floating: 120fps GPU translate3d drag header + bottom-right corner resize handle
 */
export function ResizableSideDock({
  open,
  storageKey,
  desktopWidth,
  resizing = false,
  onStartResize,
  onResetWidth,
  onClose,
  allowFloat = true,
  ariaLabel = "侧边面板",
  children,
}: ResizableSideDockProps) {
  const [floating, setFloating] = useState(false);
  const [isDesktop, setIsDesktop] = useState(true);
  const [floatRect, setFloatRect] = useState({ x: 0, y: 68, w: 420, h: 600 });
  const floatElRef = useRef<HTMLDivElement>(null);
  const floatRectRef = useRef(floatRect);
  floatRectRef.current = floatRect;
  const draggedRef = useRef(false);

  useEffect(() => {
    const sync = () => setIsDesktop(window.innerWidth >= 1024);
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<typeof floatRect>;
        if (
          typeof parsed.x === "number" &&
          typeof parsed.y === "number" &&
          typeof parsed.w === "number" &&
          typeof parsed.h === "number"
        ) {
          const w = Math.max(320, Math.min(parsed.w, window.innerWidth - 32));
          const h = Math.max(360, Math.min(parsed.h, window.innerHeight - 32));
          const maxX = Math.max(16, window.innerWidth - w - 16);
          const maxY = Math.max(16, window.innerHeight - h - 16);
          setFloatRect({
            x: Math.max(16, Math.min(parsed.x, maxX)),
            y: Math.max(16, Math.min(parsed.y, maxY)),
            w,
            h,
          });
          return;
        }
      }
      const w = Math.min(420, window.innerWidth - 48);
      const h = Math.min(620, window.innerHeight - 96);
      setFloatRect({
        x: Math.max(16, window.innerWidth - w - 24),
        y: Math.max(20, Math.round((window.innerHeight - h) / 2)),
        w,
        h,
      });
    } catch {}
  }, [storageKey]);

  const persistFloatRect = (rect: { x: number; y: number; w: number; h: number }) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(rect));
    } catch {}
  };

  const toggleFloating = () => {
    if (!allowFloat) return;
    setFloating((prev) => {
      const next = !prev;
      if (next && typeof window !== "undefined") {
        const cur = floatRectRef.current;
        const w = Math.max(320, Math.min(cur.w || 420, window.innerWidth - 32));
        const h = Math.max(360, Math.min(cur.h || 600, window.innerHeight - 32));
        const x =
          cur.x > 0
            ? Math.min(cur.x, window.innerWidth - w - 16)
            : Math.max(16, window.innerWidth - w - 24);
        const y = Math.max(16, Math.min(cur.y || 68, window.innerHeight - h - 16));
        setFloatRect({ x, y, w, h });
      }
      return next;
    });
  };

  const onHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!allowFloat || !isDesktop || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-tab-action], button, input, a")) return;

    const target = e.currentTarget;
    let dragBaseX = e.clientX;
    let dragBaseY = e.clientY;
    let isFloatingNow = floating;
    let originX = floatRectRef.current.x;
    let originY = floatRectRef.current.y;
    const width = floatRectRef.current.w;
    const height = floatRectRef.current.h;
    const maxX = Math.max(12, window.innerWidth - width - 12);
    const maxY = Math.max(12, window.innerHeight - 56);

    let moved = false;
    let rafId = 0;
    let latestX = originX;
    let latestY = originY;

    if (isFloatingNow) {
      try {
        target.setPointerCapture(e.pointerId);
      } catch {}
    }
    draggedRef.current = false;

    const applyTransform = () => {
      rafId = 0;
      const el = floatElRef.current;
      if (el) {
        el.style.transform = `translate3d(${latestX}px, ${latestY}px, 0)`;
      }
    };

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - dragBaseX;
      const dy = ev.clientY - dragBaseY;
      if (!moved && Math.hypot(dx, dy) > 6) {
        moved = true;
        draggedRef.current = true;
        document.body.style.userSelect = "none";
        if (!isFloatingNow) {
          isFloatingNow = true;
          originX = Math.max(12, Math.min(maxX, ev.clientX - Math.round(width / 2)));
          originY = Math.max(12, Math.min(maxY, ev.clientY - 22));
          dragBaseX = ev.clientX;
          dragBaseY = ev.clientY;
          latestX = originX;
          latestY = originY;
          setFloatRect({ x: Math.round(originX), y: Math.round(originY), w: width, h: height });
          setFloating(true);
          return;
        }
      }
      if (!moved || !isFloatingNow) return;
      latestX = Math.round(Math.max(12, Math.min(maxX, originX + (ev.clientX - dragBaseX))));
      latestY = Math.round(Math.max(12, Math.min(maxY, originY + (ev.clientY - dragBaseY))));
      if (!rafId) rafId = requestAnimationFrame(applyTransform);
    };

    const onUp = (ev: PointerEvent) => {
      if (rafId) cancelAnimationFrame(rafId);
      document.body.style.userSelect = "";
      try {
        if (target.hasPointerCapture(ev.pointerId)) {
          target.releasePointerCapture(ev.pointerId);
        }
      } catch {}
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (moved && isFloatingNow) {
        const next = { x: latestX, y: latestY, w: width, h: height };
        setFloatRect(next);
        persistFloatRect(next);
        setTimeout(() => {
          draggedRef.current = false;
        }, 0);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const handleCornerResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget;
    const startX = e.clientX;
    const startY = e.clientY;
    const { x, y, w: startW, h: startH } = floatRectRef.current;
    const maxW = Math.max(320, window.innerWidth - x - 12);
    const maxH = Math.max(360, window.innerHeight - y - 12);
    let latestW = startW;
    let latestH = startH;
    let rafId = 0;

    try {
      target.setPointerCapture(e.pointerId);
    } catch {}
    document.body.style.userSelect = "none";

    const applySize = () => {
      rafId = 0;
      const el = floatElRef.current;
      if (el) {
        el.style.width = `${latestW}px`;
        el.style.height = `${latestH}px`;
      }
    };

    const onMove = (ev: PointerEvent) => {
      latestW = Math.round(Math.max(320, Math.min(maxW, startW + (ev.clientX - startX))));
      latestH = Math.round(Math.max(360, Math.min(maxH, startH + (ev.clientY - startY))));
      if (!rafId) rafId = requestAnimationFrame(applySize);
    };

    const onUp = (ev: PointerEvent) => {
      if (rafId) cancelAnimationFrame(rafId);
      document.body.style.userSelect = "";
      try {
        target.releasePointerCapture(ev.pointerId);
      } catch {}
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      const next = { x, y, w: latestW, h: latestH };
      setFloatRect(next);
      persistFloatRect(next);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  if (!open) return null;

  const content = children({
    floating: allowFloat && floating && isDesktop,
    isDesktop,
    toggleFloating,
    onHeaderPointerDown,
    draggedRef,
  });

  if (allowFloat && floating && isDesktop) {
    return (
      <div
        ref={floatElRef}
        style={{
          position: "fixed",
          left: 0,
          top: 0,
          width: floatRect.w,
          height: floatRect.h,
          transform: `translate3d(${floatRect.x}px, ${floatRect.y}px, 0)`,
          willChange: "transform",
          contain: "layout style",
          zIndex: 40,
        }}
        className="overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] shadow-xl"
      >
        {content}
        {/* Bottom-right corner resize grip */}
        <div
          role="separator"
          aria-label={`拖动调整${ariaLabel}大小`}
          title="拖动调整窗口大小"
          onPointerDown={handleCornerResizePointerDown}
          className="group/corner absolute right-0 bottom-0 z-30 flex h-5 w-5 cursor-nwse-resize items-end justify-end p-1"
        >
          <span className="block h-2 w-2 rounded-br-[3px] border-r-2 border-b-2 border-[var(--muted)]/45 transition group-hover/corner:border-[var(--ink)]" />
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Backdrop only visible on tablet / mobile (< 1024px) */}
      <div
        className="fixed inset-0 z-40 bg-black/25 backdrop-blur-[1px] lg:hidden"
        onClick={onClose}
      />
      {/* Unified docked split panel on >= 1024px, slide-over on < 1024px; always relative so splitter sits cleanly on left edge */}
      <div
        style={{ ["--side-w" as string]: `${desktopWidth}px` }}
        className={`fixed inset-y-0 right-0 z-50 h-full w-full max-w-[min(92vw,420px)] border-l border-[var(--border)] shadow-2xl lg:relative lg:inset-auto lg:z-auto lg:w-[var(--side-w)] lg:max-w-[75vw] lg:shrink-0 lg:shadow-none ${
          resizing ? "" : "lg:transition-[width] lg:duration-150"
        }`}
      >
        {onStartResize && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={`拖动调整${ariaLabel}宽度`}
            title="拖动调整宽度（双击还原默认）"
            onMouseDown={(e) => {
              e.preventDefault();
              onStartResize(e.clientX);
            }}
            onDoubleClick={onResetWidth}
            className="group/resizer absolute top-0 -left-[4px] z-20 h-full w-[9px] cursor-col-resize"
          >
            <div
              className={`mx-auto h-full w-[2px] transition-colors ${
                resizing
                  ? "bg-[var(--accent-ink)]"
                  : "bg-transparent group-hover/resizer:bg-[var(--border-strong)]"
              }`}
            />
          </div>
        )}
        {content}
      </div>
    </>
  );
}
