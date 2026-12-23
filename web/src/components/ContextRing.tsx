"use client";

import React from "react";

interface ContextRingProps {
  used: number;
  size: number;
  className?: string;
}

/**
 * Minimalist 14px radial progress ring matching Antigravity / Codex composer context indicators.
 */
export function ContextRing({ used, size, className = "" }: ContextRingProps) {
  const ratio = size > 0 ? Math.min(1, Math.max(0, used / size)) : 0;
  const r = 5.5;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - ratio);
  const tone =
    ratio >= 0.85
      ? "var(--danger)"
      : ratio >= 0.6
        ? "var(--accent-ink)"
        : "var(--ink-2)";

  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      aria-hidden="true"
      className={`shrink-0 -rotate-90 ${className}`}
    >
      <circle
        cx="7"
        cy="7"
        r={r}
        fill="none"
        stroke="var(--border-strong)"
        strokeWidth="1.6"
      />
      <circle
        cx="7"
        cy="7"
        r={r}
        fill="none"
        stroke={tone}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={offset}
      />
    </svg>
  );
}
