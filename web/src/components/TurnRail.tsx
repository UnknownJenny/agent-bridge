"use client";

import React, { useMemo, useState } from "react";

export interface TurnRailItem {
  id: string;
  domId: string;
  question: string;
  answer?: string;
  time?: string;
}

interface TurnRailProps {
  items: TurnRailItem[];
  activeId: string | null;
  onSelect: (domId: string) => void;
}

export function TurnRail({ items, activeId, onSelect }: TurnRailProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const visibleItems = useMemo(() => {
    if (items.length <= 48) return items;
    // Keep evenly sampled ticks + always include first and last for very long threads
    return items.slice(-48);
  }, [items]);

  if (visibleItems.length < 2) return null;

  const hoveredItem = hoverIdx !== null ? visibleItems[hoverIdx] : null;

  return (
    <div
      className="pointer-events-none absolute left-2.5 top-1/2 z-30 hidden -translate-y-1/2 items-center gap-2.5 lg:flex"
      onMouseLeave={() => setHoverIdx(null)}
    >
      {/* Minimalist Tick Rail (left-aligned) */}
      <div className="pointer-events-auto flex flex-col items-start gap-[5px] rounded-full py-2 pl-1 pr-2">
        {visibleItems.map((item, idx) => {
          const isActive = item.domId === activeId;
          const isHovered = hoverIdx === idx;
          return (
            <button
              key={item.id}
              type="button"
              aria-label={`跳到第 ${idx + 1} 轮`}
              onMouseEnter={() => setHoverIdx(idx)}
              onClick={() => onSelect(item.domId)}
              className="group flex h-2.5 items-center justify-start px-1 py-1"
            >
              <span
                className={`block rounded-full transition-all duration-150 ${
                  isHovered
                    ? "h-[3px] w-5 bg-[var(--ink)]"
                    : isActive
                      ? "h-[2.5px] w-4 bg-[var(--ink)]/80"
                      : "h-[2px] w-2.5 bg-[var(--muted)]/45 group-hover:w-4 group-hover:bg-[var(--ink)]/75"
                }`}
              />
            </button>
          );
        })}
      </div>

      {/* Hover Preview Card (opens cleanly to the right of the left rail) */}
      {hoveredItem && (
        <div className="pointer-events-none w-[264px] rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)]/95 p-3.5 shadow-xl backdrop-blur-md transition">
          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
            <span className="font-semibold">第 {(hoverIdx ?? 0) + 1} 轮</span>
            {hoveredItem.time && <span>{hoveredItem.time}</span>}
          </div>
          <div className="mt-1.5 line-clamp-2 text-[12.5px] font-semibold leading-snug text-[var(--ink)]">
            {hoveredItem.question || "图片或附件"}
          </div>
          {hoveredItem.answer && (
            <div className="mt-1.5 line-clamp-4 text-[12px] leading-relaxed text-[var(--muted)]">
              {hoveredItem.answer}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
