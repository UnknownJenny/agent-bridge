"use client";

import React, { useEffect, useState } from "react";
import { Bookmark, Pencil, Plus, Search, Trash2, X } from "lucide-react";

export interface QuickPhrase {
  name: string;
  content: string;
}

const STORAGE_KEY = "agent-bridge:phrases:v1";

const DEFAULT_PHRASES: QuickPhrase[] = [
  {
    name: "只读分析",
    content: "先只读分析问题根因并给出方案对比，暂时不要改代码。",
  },
  {
    name: "双端互审",
    content: "请先给出实现方案，再请另一端从边界条件、性能和回归风险角度挑刺。",
  },
  {
    name: "最小验证",
    content: "给出最小可复现验证步骤和自动化校验命令，跑完把真实结果贴出来。",
  },
];

export function loadQuickPhrases(): QuickPhrase[] {
  if (typeof window === "undefined") return DEFAULT_PHRASES;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PHRASES;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_PHRASES;
    const cleaned = parsed
      .filter((x) => typeof x?.name === "string" && typeof (x?.content ?? x?.description) === "string")
      .map((x) => ({ name: x.name, content: x.content ?? x.description }));
    return cleaned.length > 0 ? cleaned : DEFAULT_PHRASES;
  } catch {
    return DEFAULT_PHRASES;
  }
}

interface PhrasesModalProps {
  open: boolean;
  onClose: () => void;
  onInsert: (text: string) => void;
  initialDraft?: string;
}

export function PhrasesModal({
  open,
  onClose,
  onInsert,
  initialDraft = "",
}: PhrasesModalProps) {
  const [items, setItems] = useState<QuickPhrase[]>([]);
  const [query, setQuery] = useState("");
  const [editingIndex, setEditingIndex] = useState<number | null>(null); // -1 = new
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setItems(loadQuickPhrases());
    setEditingIndex(null);
    setQuery("");
    setError("");
  }, [open]);

  if (!open) return null;

  const persist = (next: QuickPhrase[]) => {
    setItems(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {}
  };

  const startEdit = (idx: number) => {
    setEditingIndex(idx);
    setError("");
    if (idx >= 0 && items[idx]) {
      setName(items[idx].name);
      setContent(items[idx].content);
    } else {
      setName("");
      setContent(initialDraft.trim());
    }
  };

  const handleSave = () => {
    const cleanName = name.trim().replace(/^\//, "");
    const cleanContent = content.trim();
    if (!cleanName || !cleanContent) {
      setError("请填写短语名称和内容");
      return;
    }
    const next = items.slice();
    if (editingIndex === -1 || editingIndex === null) {
      next.unshift({ name: cleanName, content: cleanContent });
    } else {
      next[editingIndex] = { name: cleanName, content: cleanContent };
    }
    persist(next);
    setEditingIndex(null);
  };

  const handleDelete = (idx: number) => {
    const next = items.filter((_, i) => i !== idx);
    persist(next);
  };

  const filtered = items.filter((it) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return it.name.toLowerCase().includes(q) || it.content.toLowerCase().includes(q);
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[82dvh] w-full max-w-[460px] flex-col overflow-hidden rounded-3xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
          <div className="flex items-center gap-2">
            <Bookmark className="h-4 w-4 text-[var(--ink)]" />
            <span className="text-[15px] font-bold text-[var(--ink)]">
              {editingIndex === null ? "快捷短语" : editingIndex === -1 ? "新建快捷短语" : "编辑快捷短语"}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)] hover:opacity-80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-3.5">
          {editingIndex === null ? (
            <>
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索短语名称或内容…"
                    className="h-9 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] pr-3 pl-8 text-[13px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => startEdit(-1)}
                  className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl bg-[var(--charcoal)] px-3.5 text-[12.5px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-90"
                >
                  <Plus className="h-3.5 w-3.5" />
                  新建
                </button>
              </div>

              {filtered.length === 0 ? (
                <div className="py-10 text-center text-[12.5px] text-[var(--muted)]">
                  没有匹配的快捷短语
                </div>
              ) : (
                <div className="space-y-2">
                  {filtered.map((item) => {
                    const realIdx = items.indexOf(item);
                    return (
                      <div
                        key={`${item.name}-${realIdx}`}
                        className="group flex items-start justify-between gap-2 rounded-2xl border border-[var(--border)] bg-[var(--bg-sidebar)] p-3 transition hover:border-[var(--border-strong)]"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onInsert(item.content);
                            onClose();
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="text-[13px] font-semibold text-[var(--ink)]">
                            {item.name}
                          </div>
                          <div className="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-[var(--muted)]">
                            {item.content}
                          </div>
                        </button>
                        <div className="flex shrink-0 items-center gap-1 opacity-70 group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={() => startEdit(realIdx)}
                            title="编辑"
                            className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(realIdx)}
                            title="删除"
                            className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[var(--muted)]">
                  短语名称
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：只读审查、最小回归测试…"
                  className="h-9 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 text-[13px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[var(--muted)]">
                  插入内容
                </label>
                <textarea
                  rows={4}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="点击后自动填入输入框的常用提示词…"
                  className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] p-3 text-[13px] leading-relaxed text-[var(--ink)] outline-none focus:border-[var(--ink)]"
                />
              </div>
              {error && <div className="text-[12px] text-[var(--danger)]">{error}</div>}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setEditingIndex(null)}
                  className="h-9 rounded-full px-4 text-[13px] text-[var(--muted)] hover:text-[var(--ink)]"
                >
                  返回
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  className="h-9 rounded-full bg-[var(--charcoal)] px-5 text-[13px] font-semibold text-[var(--charcoal-fg)] hover:opacity-90"
                >
                  保存短语
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
