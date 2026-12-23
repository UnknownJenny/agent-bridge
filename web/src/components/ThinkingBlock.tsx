"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileEdit,
  Loader2,
  Sparkles,
  Terminal,
  Wrench,
} from "lucide-react";
import type { ActivityItem } from "@/lib/types";

interface ThinkingBlockProps {
  thought?: string;
  activities?: ActivityItem[];
  statusText?: string;
  streaming?: boolean;
  hasAnswer?: boolean;
}

export function ThinkingBlock({
  thought = "",
  activities = [],
  statusText = "",
  streaming = false,
  hasAnswer = false,
}: ThinkingBlockProps) {
  const cleanThought = thought.trim();
  const actCount = activities.length;
  const hasContent = Boolean(cleanThought || actCount > 0 || (streaming && statusText));

  // Auto-expand while thinking before answer text begins; auto-collapse once answer finishes
  const [manualToggle, setManualToggle] = useState<boolean | null>(null);
  const thoughtBoxRef = useRef<HTMLDivElement>(null);

  const expanded =
    manualToggle !== null
      ? manualToggle
      : Boolean(streaming && !hasAnswer && (cleanThought || actCount > 0));

  useEffect(() => {
    if (expanded && streaming && thoughtBoxRef.current) {
      thoughtBoxRef.current.scrollTop = thoughtBoxRef.current.scrollHeight;
    }
  }, [expanded, streaming, cleanThought, actCount]);

  // Reset manual override once streaming finishes if user never touched it
  useEffect(() => {
    if (!streaming && manualToggle === null) {
      // Automatically stays collapsed when finished
    }
  }, [streaming, manualToggle]);

  if (!hasContent && !streaming) return null;

  const summaryLabel = streaming
    ? statusText || (cleanThought ? "正在深度思考…" : actCount > 0 ? activities[actCount - 1].title : "思考中…")
    : [
        cleanThought ? `思考过程（${cleanThought.length} 字）` : null,
        actCount > 0 ? `${actCount} 步工具执行` : null,
      ]
        .filter(Boolean)
        .join(" · ") || "思考过程";

  const canExpand = Boolean(cleanThought || actCount > 0);

  return (
    <div className="mb-3 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)]/80">
      <button
        type="button"
        onClick={() => canExpand && setManualToggle(!expanded)}
        className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[12px] transition ${
          canExpand ? "cursor-pointer hover:text-[var(--ink)]" : "cursor-default"
        }`}
      >
        <span className="flex min-w-0 items-center gap-2 text-[var(--muted)]">
          {streaming ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-ink)]" />
          ) : (
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
          )}
          <span className="truncate font-medium text-[var(--ink-2)]">{summaryLabel}</span>
        </span>
        {canExpand && (
          <span className="shrink-0 text-[var(--muted)]">
            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </span>
        )}
      </button>

      {expanded && canExpand && (
        <div
          ref={thoughtBoxRef}
          className="max-h-56 overflow-y-auto border-t border-[var(--border)]/70 px-3 py-2.5 space-y-2.5"
        >
          {cleanThought && (
            <div className="whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[var(--muted)]">
              {cleanThought}
            </div>
          )}

          {actCount > 0 && (
            <div className="space-y-1.5">
              {activities.map((a) => {
                const running = a.status === "running" || a.status === "in_progress" || a.status === "pending";
                const Icon =
                  a.kind === "command"
                    ? Terminal
                    : a.kind === "file"
                      ? FileEdit
                      : Wrench;
                return (
                  <div
                    key={a.id}
                    className="flex items-center gap-2 rounded-lg bg-[var(--bg-sidebar)] px-2.5 py-1.5 text-[12px] text-[var(--ink-2)]"
                  >
                    {running ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--accent-ink)]" />
                    ) : (
                      <Check className="h-3 w-3 shrink-0 text-[var(--muted)]" />
                    )}
                    <Icon className="h-3 w-3 shrink-0 text-[var(--muted)]" />
                    <span className="truncate font-mono text-[11.5px]">{a.title}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
