"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";

export interface ComboboxOption {
  value: string;
  label: string;
  description?: string;
  icon?: React.ReactNode;
  keywords?: string;
}

interface ComboboxProps {
  value: string;
  onChange: (value: string) => void;
  options: ComboboxOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  allowCustomValue?: boolean;
  label?: string;
  direction?: "down" | "up";
}

export function Combobox({
  value,
  onChange,
  options,
  placeholder = "请选择…",
  searchPlaceholder = "搜索选项…",
  emptyText = "无匹配项",
  allowCustomValue = false,
  label,
  direction = "down",
}: ComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selected = useMemo(
    () => options.find((o) => o.value === value) || null,
    [options, value],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q) ||
        (o.description || "").toLowerCase().includes(q) ||
        (o.keywords || "").toLowerCase().includes(q),
    );
  }, [options, query]);

  const showCustom =
    allowCustomValue &&
    query.trim().length > 0 &&
    !options.some((o) => o.value.toLowerCase() === query.trim().toLowerCase());

  useEffect(() => {
    if (!open) return;
    setActiveIdx(0);
    setTimeout(() => inputRef.current?.focus(), 10);

    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const commitValue = (val: string) => {
    onChange(val);
    setQuery("");
    setOpen(false);
  };

  const totalCount = filtered.length + (showCustom ? 1 : 0);

  return (
    <div ref={rootRef} className="relative w-full">
      {label && (
        <div className="mb-1.5 text-[12px] font-medium text-[var(--muted)]">{label}</div>
      )}

      {/* Trigger Button */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={`flex h-10 w-full items-center justify-between gap-2 rounded-xl border px-3 text-left transition ${
          open
            ? "border-[var(--ink)] bg-[var(--bg-surface)]"
            : "border-[var(--border)] bg-[var(--bg-sidebar)] hover:border-[var(--border-strong)]"
        }`}
      >
        <span className="flex min-w-0 items-center gap-2">
          {selected?.icon && <span className="shrink-0">{selected.icon}</span>}
          <span
            className={`truncate text-[13.5px] ${
              selected || value ? "font-medium text-[var(--ink)]" : "text-[var(--muted)]"
            }`}
          >
            {selected ? selected.label : value || placeholder}
          </span>
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-[var(--muted)] transition-transform duration-150 ${
            open ? "rotate-180 text-[var(--ink)]" : ""
          }`}
        />
      </button>

      {/* Searchable Popover Panel */}
      {open && (
        <div
          className={`absolute left-0 right-0 z-50 overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-xl ${
            direction === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5"
          }`}
        >
          {/* Search Input Row */}
          <div className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIdx(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" && totalCount > 0) {
                  e.preventDefault();
                  setActiveIdx((i) => (i + 1) % totalCount);
                } else if (e.key === "ArrowUp" && totalCount > 0) {
                  e.preventDefault();
                  setActiveIdx((i) => (i - 1 + totalCount) % totalCount);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (activeIdx < filtered.length) {
                    commitValue(filtered[activeIdx].value);
                  } else if (showCustom) {
                    commitValue(query.trim());
                  }
                }
              }}
              placeholder={searchPlaceholder}
              className="w-full bg-transparent text-[13.5px] text-[var(--ink)] outline-none placeholder:text-[var(--muted)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="rounded-full p-0.5 text-[var(--muted)] hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Options List */}
          <div className="max-h-56 overflow-y-auto p-1.5">
            {filtered.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isActive = idx === activeIdx;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => commitValue(opt.value)}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition ${
                    isActive ? "bg-[var(--bg-soft)]" : ""
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    {opt.icon && <span className="shrink-0">{opt.icon}</span>}
                    <div className="min-w-0">
                      <div className="truncate text-[13.5px] font-medium text-[var(--ink)]">
                        {opt.label}
                      </div>
                      {opt.description && (
                        <div className="truncate text-[12px] text-[var(--muted)]">
                          {opt.description}
                        </div>
                      )}
                    </div>
                  </div>
                  {isSelected && <Check className="h-4 w-4 shrink-0 text-[var(--ink)]" />}
                </button>
              );
            })}

            {showCustom && (
              <button
                type="button"
                onMouseEnter={() => setActiveIdx(filtered.length)}
                onClick={() => commitValue(query.trim())}
                className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition ${
                  activeIdx === filtered.length ? "bg-[var(--bg-soft)]" : ""
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate text-[13.5px] font-medium text-[var(--ink)]">
                    使用路径：{query.trim()}
                  </div>
                  <div className="text-[12px] text-[var(--muted)]">按 Enter 确认自定义目录</div>
                </div>
              </button>
            )}

            {filtered.length === 0 && !showCustom && (
              <div className="py-5 text-center text-[12px] text-[var(--muted)]">{emptyText}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
