"use client";

import React, { useEffect, useState } from "react";
import { Folder, Search, X } from "lucide-react";
import { Switch } from "./ui/Switch";

interface HiddenProjectsModalProps {
  open: boolean;
  allProjects: Array<{ name: string; count: number; hidden: boolean }>;
  onClose: () => void;
  onToggleProject: (project: string, nextVisible: boolean) => void;
  onUnhideAll: () => void;
}

export function HiddenProjectsModal({
  open,
  allProjects,
  onClose,
  onToggleProject,
  onUnhideAll,
}: HiddenProjectsModalProps) {
  const [q, setQ] = useState("");

  useEffect(() => {
    if (!open) return;
    setQ("");
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const hiddenCount = allProjects.filter((p) => p.hidden).length;
  const filtered = allProjects.filter(
    (p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()),
  );

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center bg-black/35 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[82dvh] w-full max-w-[420px] flex-col rounded-3xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-6 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-[16px] font-bold text-[var(--ink)]">管理左侧项目展示</h3>
            <p className="mt-0.5 text-[12px] text-[var(--muted)]">
              仅控制左侧是否显示，不会删除磁盘代码或原厂对话
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)] hover:opacity-80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex h-9 items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 focus-within:border-[var(--ink)] focus-within:bg-[var(--bg-surface)]">
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="筛选项目文件夹…"
            className="w-full bg-transparent text-[13.5px] text-[var(--ink)] outline-none placeholder:text-[var(--muted)]"
          />
          {q && (
            <button
              type="button"
              onClick={() => setQ("")}
              className="rounded-full p-0.5 text-[var(--muted)] hover:text-[var(--ink)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto space-y-1.5 pr-0.5">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-[12px] text-[var(--muted)]">暂无匹配项目</div>
          ) : (
            filtered.map((p) => (
              <div
                key={p.name}
                className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--bg-sidebar)]/70 px-3.5 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                  <span className="truncate text-[13.5px] font-medium text-[var(--ink)]">
                    {p.name}
                  </span>
                  <span className="shrink-0 text-[12px] text-[var(--muted)]">{p.count}</span>
                </div>
                <Switch
                  checked={!p.hidden}
                  onChange={(visible) => onToggleProject(p.name, visible)}
                  label={`显示项目 ${p.name}`}
                />
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border)] pt-3">
          <span className="text-[12px] text-[var(--muted)]">
            {hiddenCount > 0 ? `已隐藏 ${hiddenCount} 个项目` : "当前全部项目均已展示"}
          </span>
          <div className="flex items-center gap-2">
            {hiddenCount > 0 && (
              <button
                type="button"
                onClick={onUnhideAll}
                className="h-8 rounded-full border border-[var(--border-strong)] px-3.5 text-[12px] font-medium text-[var(--ink)] transition hover:bg-[var(--bg-soft)]"
              >
                全部恢复显示
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="h-8 rounded-full bg-[var(--charcoal)] px-4 text-[12px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-85"
            >
              完成
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
