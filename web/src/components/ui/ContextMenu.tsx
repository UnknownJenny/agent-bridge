"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";

export type ContextMenuEntry =
  | { kind: "divider"; id: string }
  | {
      kind?: "item";
      id: string;
      label: string;
      icon?: React.ReactNode;
      danger?: boolean;
      disabled?: boolean;
      onClick?: () => void;
      children?: Array<{
        id: string;
        label: string;
        icon?: React.ReactNode;
        onClick: () => void;
      }>;
    };

interface ContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  items: ContextMenuEntry[];
  onClose: () => void;
}

export function ContextMenu({ open, x, y, items, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [openSubId, setOpenSubId] = useState<string | null>(null);
  const [subSide, setSubSide] = useState<"right" | "left" | "inline">("right");

  useEffect(() => {
    if (!open) {
      setOpenSubId(null);
      return;
    }
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onScroll = () => onClose();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, onClose]);

  useLayoutEffect(() => {
    if (!open) return;
    const el = menuRef.current;
    const w = el?.offsetWidth || 216;
    const h = el?.offsetHeight || 280;
    const pad = 10;
    const left = Math.max(pad, Math.min(x, window.innerWidth - w - pad));
    const top = Math.max(pad, Math.min(y, window.innerHeight - h - pad));
    setPos({ left, top });
    if (window.innerWidth < 520) {
      setSubSide("inline");
    } else {
      setSubSide(left + w + 210 > window.innerWidth ? "left" : "right");
    }
  }, [open, x, y, items.length]);

  if (!open || items.length === 0) return null;

  return (
    <div
      ref={menuRef}
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[70] min-w-[208px] rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1.5 shadow-2xl select-none"
    >
      {items.map((item) => {
        if (item.kind === "divider") {
          return <div key={item.id} className="my-1 h-px bg-[var(--border)]" />;
        }

        const hasSub = Array.isArray(item.children) && item.children.length > 0;
        const subOpen = hasSub && openSubId === item.id;

        return (
          <div
            key={item.id}
            className="relative"
            onMouseEnter={() => {
              if (subSide !== "inline") setOpenSubId(hasSub ? item.id : null);
            }}
          >
            <button
              type="button"
              disabled={item.disabled}
              onClick={() => {
                if (hasSub) {
                  setOpenSubId((cur) => (cur === item.id ? null : item.id));
                  return;
                }
                onClose();
                item.onClick?.();
              }}
              className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] transition disabled:opacity-40 ${
                item.danger
                  ? "text-[var(--danger)] hover:bg-[var(--danger-soft)]"
                  : subOpen
                    ? "bg-[var(--bg-soft)] text-[var(--ink)]"
                    : "text-[var(--ink)] hover:bg-[var(--bg-soft)]"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                {item.icon && (
                  <span
                    className={`shrink-0 ${
                      item.danger ? "text-[var(--danger)]" : "text-[var(--muted)]"
                    }`}
                  >
                    {item.icon}
                  </span>
                )}
                <span className="truncate font-medium">{item.label}</span>
              </span>
              {hasSub && (
                <ChevronRight
                  className={`h-3.5 w-3.5 shrink-0 text-[var(--muted)] transition-transform ${
                    subSide === "inline" && subOpen ? "rotate-90" : ""
                  }`}
                />
              )}
            </button>

            {subOpen && item.children && subSide === "inline" && (
              <div className="mt-1 space-y-0.5 rounded-xl bg-[var(--bg-sidebar)] p-1">
                {item.children.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => {
                      onClose();
                      sub.onClick();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] font-medium text-[var(--ink-2)] active:bg-[var(--bg-soft)]"
                  >
                    {sub.icon && <span className="shrink-0 text-[var(--muted)]">{sub.icon}</span>}
                    <span className="truncate">{sub.label}</span>
                  </button>
                ))}
              </div>
            )}

            {subOpen && item.children && subSide !== "inline" && (
              <div
                className={`absolute top-0 z-[75] min-w-[196px] rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1.5 shadow-2xl ${
                  subSide === "right" ? "left-full ml-1.5" : "right-full mr-1.5"
                }`}
              >
                {item.children.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => {
                      onClose();
                      sub.onClick();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[12.5px] font-medium text-[var(--ink)] transition hover:bg-[var(--bg-soft)]"
                  >
                    {sub.icon && <span className="shrink-0 text-[var(--muted)]">{sub.icon}</span>}
                    <span className="truncate">{sub.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
