"use client";

import React, { useState } from "react";
import { ChevronDown, ChevronRight, Quote } from "lucide-react";
import type { QuoteItem } from "@/lib/types";

interface QuoteListProps {
  quotes?: QuoteItem[];
  accent?: boolean;
  className?: string;
}

export function QuoteCard({
  quote,
  accent = false,
}: {
  quote: QuoteItem;
  accent?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const text = (quote.text || "").trim();
  if (!text) return null;
  const singleLine = text.replace(/\s+/g, " ");
  const isLong = singleLine.length > 96 || text.includes("\n");

  return (
    <div
      onClick={() => isLong && setExpanded((v) => !v)}
      className={`group rounded-xl border px-3 py-2 text-left transition ${
        accent
          ? "border-[var(--accent-soft)] bg-[var(--accent-light)]/60"
          : "border-[var(--border)] bg-[var(--bg-surface)]/80"
      } ${isLong ? "cursor-pointer hover:border-[var(--border-strong)]" : ""}`}
    >
      <div className="flex items-start gap-2">
        <Quote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
        <div className="min-w-0 flex-1 space-y-0.5">
          {quote.source && (
            <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--muted)]">
              <span className="truncate">{quote.source}</span>
              {isLong && (
                <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-[var(--muted)] group-hover:text-[var(--ink)]">
                  {expanded ? (
                    <>
                      收起 <ChevronDown className="h-3 w-3" />
                    </>
                  ) : (
                    <>
                      展开 <ChevronRight className="h-3 w-3" />
                    </>
                  )}
                </span>
              )}
            </div>
          )}
          {expanded ? (
            <div className="whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[var(--ink-2)]">
              {text}
            </div>
          ) : (
            <div className="line-clamp-2 break-words text-[12.5px] leading-snug text-[var(--ink-2)]">
              {singleLine}
            </div>
          )}
        </div>
        {!quote.source && isLong && (
          <span className="mt-0.5 shrink-0 text-[var(--muted)] group-hover:text-[var(--ink)]">
            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </span>
        )}
      </div>
    </div>
  );
}

export function QuoteList({ quotes, accent = false, className = "" }: QuoteListProps) {
  if (!quotes || quotes.length === 0) return null;
  return (
    <div className={`space-y-1.5 ${className}`}>
      {quotes.map((q, idx) => (
        <QuoteCard key={q.id || idx} quote={q} accent={accent} />
      ))}
    </div>
  );
}
