"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  Copy,
  CornerUpLeft,
  MessageSquarePlus,
  Plus,
  SlidersHorizontal,
  Square,
  Trash2,
  X,
} from "lucide-react";
import type { ModelCatalog, QuoteItem, SideThread } from "@/lib/types";
import { clockTime, fmtTokens, relTime } from "@/lib/api";
import { getAgentBrand } from "@/lib/agents";
import { AgentAvatar } from "./AgentAvatar";
import { ContextRing } from "./ContextRing";
import { MarkdownView } from "./MarkdownView";
import { QuoteCard, QuoteList } from "./QuoteCard";
import { ThinkingBlock } from "./ThinkingBlock";
import { Combobox } from "./ui/Combobox";

interface SideThreadPanelProps {
  open: boolean;
  parentTitle: string;
  threads: SideThread[];
  activeThreadId: string | null;
  draftQuote: QuoteItem | null;
  draftAgent: "antigravity" | "codex";
  modelCatalog?: ModelCatalog;
  mdPreview: boolean;
  desktopWidth?: number;
  resizing?: boolean;
  onStartResize?: (clientX: number) => void;
  onResetWidth?: () => void;
  onClose: () => void;
  onSelectThread: (id: string | null) => void;
  onDraftAgentChange: (a: "antigravity" | "codex") => void;
  onClearDraftQuote: () => void;
  onStartNewDraft: () => void;
  onCreateAndSend: (payload: {
    agent: "antigravity" | "codex";
    text: string;
    anchorQuote: QuoteItem | null;
    model?: string;
    effort?: string;
    mode?: string;
  }) => Promise<void>;
  onSendFollowUp: (
    threadId: string,
    payload: {
      agent: "antigravity" | "codex";
      text: string;
      model?: string;
      effort?: string;
      mode?: string;
    },
  ) => Promise<void>;
  onStopThread: (threadId: string) => Promise<void>;
  onCompactThread?: (threadId: string) => Promise<void>;
  onDeleteThread: (threadId: string) => Promise<void>;
  onBringToMain: (quote: QuoteItem) => void;
  onToast: (msg: string) => void;
  onZoomImage: (src: string) => void;
}

export function SideThreadPanel({
  open,
  parentTitle,
  threads,
  activeThreadId,
  draftQuote,
  draftAgent,
  modelCatalog,
  mdPreview,
  desktopWidth = 410,
  resizing = false,
  onStartResize,
  onResetWidth,
  onClose,
  onSelectThread,
  onDraftAgentChange,
  onClearDraftQuote,
  onStartNewDraft,
  onCreateAndSend,
  onSendFollowUp,
  onStopThread,
  onCompactThread,
  onDeleteThread,
  onBringToMain,
  onToast,
  onZoomImage,
}: SideThreadPanelProps) {
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [replyAgent, setReplyAgent] = useState<"antigravity" | "codex">(draftAgent);
  const [sideModel, setSideModel] = useState("");
  const [sideEffort, setSideEffort] = useState("");
  const [sideMode, setSideMode] = useState("");
  const [cfgOpen, setCfgOpen] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const cfgRef = useRef<HTMLDivElement>(null);

  const activeThread = useMemo(
    () => (activeThreadId ? threads.find((t) => t.id === activeThreadId) || null : null),
    [activeThreadId, threads],
  );

  // Sync reply agent selector when switching between draft and saved thread
  useEffect(() => {
    if (activeThread) {
      setReplyAgent(activeThread.agent);
      setSideModel(
        activeThread.agent === "codex"
          ? activeThread.codexModel || ""
          : activeThread.agyModel || "",
      );
      setSideEffort(
        activeThread.agent === "codex"
          ? activeThread.codexEffort || ""
          : activeThread.agyEffort || "",
      );
      setSideMode(
        activeThread.agent === "codex"
          ? activeThread.codexMode || ""
          : activeThread.agyMode || "",
      );
    } else {
      setReplyAgent(draftAgent);
      setSideModel("");
      setSideEffort("");
      setSideMode("");
    }
    setCfgOpen(false);
  }, [activeThread?.id, activeThread?.agent, draftAgent]);

  useEffect(() => {
    if (!cfgOpen) return;
    const onDown = (e: MouseEvent) => {
      if (cfgRef.current && !cfgRef.current.contains(e.target as Node)) setCfgOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [cfgOpen]);

  // Auto-focus side composer whenever opened with a fresh quote or switched to draft
  useEffect(() => {
    if (open && !activeThread) {
      const t = setTimeout(() => inputRef.current?.focus(), 60);
      return () => clearTimeout(t);
    }
  }, [open, activeThread, draftQuote]);

  // Auto-scroll when messages arrive
  const msgCount = activeThread?.messages?.length || 0;
  useEffect(() => {
    if (!open || !activeThread) return;
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [open, activeThread?.id, msgCount]);

  // Auto-resize textarea
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(44, Math.min(180, el.scrollHeight))}px`;
  }, [input]);

  if (!open) return null;

  const isRunning = activeThread?.status === "running";
  const effectiveAgent = activeThread ? replyAgent : draftAgent;

  const handleAgentPick = (a: "antigravity" | "codex") => {
    setReplyAgent(a);
    setSideModel(a === "codex" ? activeThread?.codexModel || "" : activeThread?.agyModel || "");
    setSideEffort(a === "codex" ? activeThread?.codexEffort || "" : activeThread?.agyEffort || "");
    setSideMode(a === "codex" ? activeThread?.codexMode || "" : activeThread?.agyMode || "");
    if (!activeThread) onDraftAgentChange(a);
  };

  const handleSubmit = async () => {
    const trimmed = input.trim();
    if (!trimmed || sending || isRunning) return;
    setSending(true);
    setCfgOpen(false);
    try {
      if (activeThread) {
        await onSendFollowUp(activeThread.id, {
          agent: replyAgent,
          text: trimmed,
          model: sideModel || undefined,
          effort: sideEffort || undefined,
          mode: sideMode || undefined,
        });
      } else {
        await onCreateAndSend({
          agent: draftAgent,
          text: trimmed,
          anchorQuote: draftQuote,
          model: sideModel || undefined,
          effort: sideEffort || undefined,
          mode: sideMode || undefined,
        });
      }
      setInput("");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "发送失败");
    } finally {
      setSending(false);
    }
  };

  const sideCat = effectiveAgent === "codex" ? modelCatalog?.codex : modelCatalog?.antigravity;
  const effectiveSideModel = sideModel || sideCat?.defaultModel || "";
  const effectiveSideEffort = sideEffort || sideCat?.defaultEffort || "";
  const effectiveSideMode = sideMode || sideCat?.defaultMode || "";
  const sideUsage = activeThread?.usage?.[effectiveAgent];
  const sideEffortOptions = (() => {
    if (!sideCat) return [];
    const curM = sideCat.models.find((m) => m.value === effectiveSideModel);
    if (curM?.efforts?.length) {
      return curM.efforts.map((v) => ({
        value: v,
        name: sideCat.efforts.find((e) => e.value === v)?.name || v,
      }));
    }
    return sideCat.efforts;
  })();

  const threadOptions = threads.map((t) => ({
    value: t.id,
    label: t.title || "侧边追问",
    description: `${t.agent === "codex" ? "Codex" : "Antigravity"} · ${t.messages.filter((m) => m.role === "assistant").length} 轮 · ${relTime(t.updatedAtMs)}`,
    icon: <AgentAvatar agent={t.agent} size="sm" />,
  }));

  const panelBody = (
    <aside className="flex h-full w-full flex-col bg-[var(--bg-canvas)] text-[var(--ink)]">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <MessageSquarePlus className="h-4 w-4 shrink-0 text-[var(--ink-2)]" />
          <span className="truncate text-[14px] font-bold text-[var(--ink)]">侧边追问</span>
          {threads.length > 0 && (
            <span className="rounded-full bg-[var(--bg-soft)] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--muted)]">
              {threads.length}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onStartNewDraft}
            title="新建侧边追问"
            className="flex h-7 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 text-[12px] font-medium text-[var(--ink-2)] transition hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
          >
            <Plus className="h-3.5 w-3.5" />
            新建
          </button>
          {activeThread && (
            <button
              type="button"
              onClick={() => onDeleteThread(activeThread.id)}
              title="删除这条侧边追问"
              className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] transition hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title="收起侧边追问"
            className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Saved Side-Threads Switcher (reuses unified Combobox!) */}
      {threads.length > 0 && (
        <div className="border-b border-[var(--border)] bg-[var(--bg-sidebar)]/60 px-4 py-2.5">
          <Combobox
            value={activeThread ? activeThread.id : ""}
            onChange={(val) => onSelectThread(val || null)}
            options={threadOptions}
            placeholder="新侧边追问（或切换历史追问…）"
            searchPlaceholder="搜索侧边追问…"
            emptyText="无匹配的侧边追问"
          />
        </div>
      )}

      {/* Body Stream */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {/* Anchor Quote ("Started from ...") */}
        {activeThread?.anchorQuote ? (
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-[var(--muted)]">锚定自原对话</div>
            <QuoteCard quote={activeThread.anchorQuote} accent />
          </div>
        ) : !activeThread && draftQuote ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-[var(--muted)]">
              <span>锚定自原对话</span>
              <button
                type="button"
                onClick={onClearDraftQuote}
                className="text-[var(--muted)] hover:text-[var(--ink)]"
              >
                清除引用
              </button>
            </div>
            <QuoteCard quote={draftQuote} accent />
          </div>
        ) : null}

        {/* Empty / Draft Guidance */}
        {!activeThread && (
          <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-sidebar)]/60 px-4 py-5 text-center space-y-1.5">
            <div className="text-[13.5px] font-semibold text-[var(--ink)]">
              独立侧边追问 · 不打断主对话
            </div>
            <p className="text-[12px] leading-relaxed text-[var(--muted)]">
              针对「{parentTitle || "当前会话"}」单独向 Antigravity 或 Codex 追问细节；得出结论后可一键带回主对话。
            </p>
          </div>
        )}

        {/* Side Thread Messages */}
        {activeThread?.messages.map((m) => {
          if (m.role === "user") {
            return (
              <div key={m.id} className="flex justify-end">
                <div className="max-w-[90%] rounded-2xl rounded-br-[6px] bg-[var(--msg-user-bg)] px-3.5 py-2.5">
                  <div className="mb-1 flex items-center gap-1.5 text-[11px] text-[var(--muted)]">
                    <span>你</span>
                    <span>·</span>
                    <span>{clockTime(m.createdAtMs) || relTime(m.createdAtMs)}</span>
                  </div>
                  <QuoteList quotes={m.quotes} className="mb-2" />
                  <MarkdownView text={m.text} raw={!mdPreview} onZoomImage={onZoomImage} />
                </div>
              </div>
            );
          }

          const speaker = m.agent || activeThread.agent;
          const brand = getAgentBrand(speaker);
          return (
            <div key={m.id} className="flex items-start gap-2.5">
              <div className="pt-0.5">
                <AgentAvatar agent={speaker} size="sm" streaming={Boolean(m.streaming)} />
              </div>
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center gap-2 text-[11.5px]">
                  <span className="font-semibold text-[var(--ink)]">{brand.name}</span>
                  {m.streaming && (
                    <span className="rounded-full bg-[var(--accent-light)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-ink)]">
                      思考输出中
                    </span>
                  )}
                  {m.failed && <span className="text-[var(--danger)]">已中断</span>}
                  <span className="text-[var(--muted)]">
                    {clockTime(m.createdAtMs) || relTime(m.createdAtMs)}
                  </span>
                </div>

                <article
                  style={
                    m.failed
                      ? undefined
                      : {
                          backgroundColor: brand.bubbleBg,
                          borderColor: brand.bubbleBorder,
                        }
                  }
                  className={`rounded-2xl rounded-tl-[6px] border px-3.5 py-3 ${
                    m.failed ? "border-[var(--danger)]/30 bg-[var(--danger-soft)]" : ""
                  }`}
                >
                  <ThinkingBlock
                    thought={m.thought}
                    activities={m.activities}
                    statusText={m.statusText}
                    streaming={Boolean(m.streaming)}
                    hasAnswer={Boolean(m.text && m.text.trim())}
                  />
                  {m.text && m.text.trim() ? (
                    <MarkdownView text={m.text} raw={!mdPreview} onZoomImage={onZoomImage} />
                  ) : null}
                </article>

                {!m.streaming && !m.failed && m.text && (
                  <div className="flex items-center gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        onBringToMain({
                          id: `q_side_${Date.now()}`,
                          text: m.text.slice(0, 2000),
                          source: `侧边追问 · ${brand.name}`,
                          sender: speaker,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-2)] transition hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
                    >
                      <CornerUpLeft className="h-3 w-3" />
                      带回主对话
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(m.text);
                          onToast("已复制侧边回复");
                        } catch {}
                      }}
                      className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11.5px] text-[var(--muted)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
                    >
                      <Copy className="h-3 w-3" />
                      复制
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}

        <div ref={bottomRef} className="h-1 shrink-0" />
      </div>

      {/* Bottom Side Composer */}
      <div className="relative border-t border-[var(--border)] bg-[var(--bg-canvas)] px-3.5 pt-2.5 pb-[calc(12px+env(safe-area-inset-bottom,0px))]">
        {cfgOpen && sideCat && (
          <div
            ref={cfgRef}
            className="absolute right-3.5 bottom-full left-3.5 z-30 mb-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 shadow-xl space-y-3"
          >
            <div className="space-y-1">
              <div className="text-[11px] font-bold text-[var(--muted)]">
                {effectiveAgent === "codex" ? "Codex 模型" : "Antigravity 模型"}
              </div>
              <Combobox
                value={effectiveSideModel}
                onChange={(v) => {
                  setSideModel(v);
                  const m = sideCat.models.find((x) => x.value === v);
                  if (m?.efforts?.length && !m.efforts.includes(effectiveSideEffort)) {
                    setSideEffort(m.efforts.includes("medium") ? "medium" : m.efforts[0]);
                  }
                }}
                direction="up"
                options={sideCat.models.map((m) => ({
                  value: m.value,
                  label: m.name,
                }))}
                searchPlaceholder="搜索模型…"
              />
            </div>
            <div className="space-y-1">
              <div className="text-[11px] font-bold text-[var(--muted)]">
                {effectiveAgent === "codex" ? "推理档位" : "思考档位"}
              </div>
              <div
                className={`grid gap-1 rounded-xl bg-[var(--bg-soft)] p-1 ${
                  sideEffortOptions.length <= 4 ? "grid-cols-4" : "grid-cols-3"
                }`}
              >
                {sideEffortOptions.map((e) => (
                  <button
                    key={e.value}
                    type="button"
                    onClick={() => setSideEffort(e.value)}
                    className={`rounded-lg py-1 text-[11.5px] transition ${
                      effectiveSideEffort === e.value
                        ? "bg-[var(--charcoal)] font-semibold text-[var(--charcoal-fg)]"
                        : "text-[var(--ink-2)] hover:text-[var(--ink)]"
                    }`}
                  >
                    {e.name}
                  </button>
                ))}
              </div>
            </div>
            {sideCat.modes && sideCat.modes.length > 0 && (
              <div className="space-y-1">
                <div className="text-[11px] font-bold text-[var(--muted)]">执行模式</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {sideCat.modes.map((m) => (
                    <button
                      key={m.value}
                      type="button"
                      title={m.description}
                      onClick={() => setSideMode(m.value)}
                      className={`rounded-xl border px-2.5 py-1.5 text-left transition ${
                        effectiveSideMode === m.value
                          ? "border-[var(--ink)] bg-[var(--bg-soft)] text-[var(--ink)]"
                          : "border-[var(--border)] text-[var(--ink-2)] hover:border-[var(--border-strong)]"
                      }`}
                    >
                      <div className="text-[11.5px] font-semibold">{m.name}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 pt-2.5 pb-2 focus-within:border-[var(--border-strong)]">
          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder={
              activeThread
                ? "继续侧边追问… (Enter 发送，Shift+Enter 换行)"
                : "输入你想单独追问的问题… (Enter 发送)"
            }
            className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--muted)] outline-none"
          />

          <div className="mt-2 flex items-center justify-between gap-2">
            {/* Compact Agent Switcher (Antigravity | Codex) + Model/Tier Config */}
            <div className="flex min-w-0 items-center gap-1.5">
              <div className="inline-flex rounded-full bg-[var(--bg-soft)] p-0.5 text-[11.5px]">
                {(
                  [
                    ["antigravity", "Agy"],
                    ["codex", "Codex"],
                  ] as ["antigravity" | "codex", string][]
                ).map(([id, label]) => {
                  const active = effectiveAgent === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => handleAgentPick(id)}
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 transition ${
                        active
                          ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                          : "text-[var(--muted)] hover:text-[var(--ink)]"
                      }`}
                    >
                      <AgentAvatar agent={id} size="xs" />
                      {label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setCfgOpen((v) => !v)}
                title="切换侧边追问模型与思考档位"
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition ${
                  cfgOpen
                    ? "border-[var(--ink)] bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
                    : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--muted)] hover:text-[var(--ink)]"
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {sideUsage?.used ? (
                <button
                  type="button"
                  disabled={isRunning || !activeThread || !onCompactThread}
                  onClick={() => activeThread && onCompactThread?.(activeThread.id)}
                  title={`侧边上下文 ${fmtTokens(sideUsage.used)} / ${fmtTokens(sideUsage.size || 1048576)}（点击压缩 /compact）`}
                  className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[11px] tabular-nums text-[var(--muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--ink)] disabled:opacity-50"
                >
                  <ContextRing used={sideUsage.used} size={sideUsage.size || 1048576} />
                  {fmtTokens(sideUsage.used)}
                </button>
              ) : null}
              {isRunning && activeThread && (
                <button
                  type="button"
                  onClick={() => onStopThread(activeThread.id)}
                  className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--danger-soft)] px-2.5 text-[11.5px] font-semibold text-[var(--danger)]"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  停止
                </button>
              )}
              <button
                type="button"
                onClick={handleSubmit}
                disabled={sending || isRunning || !input.trim()}
                title="发送侧边追问"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--charcoal)] text-[var(--charcoal-fg)] transition hover:opacity-85 disabled:opacity-35"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      {/* Backdrop only visible on tablet / mobile (< 1024px) */}
      <div
        className="fixed inset-0 z-40 bg-black/25 backdrop-blur-[1px] lg:hidden"
        onClick={onClose}
      />
      {/* Single mounted panel (no duplicate refs): slide-over on < 1024px, drag-resizable split on >= 1024px */}
      <div
        style={{ ["--side-w" as string]: `${desktopWidth}px` }}
        className="fixed inset-y-0 right-0 z-50 h-full w-full max-w-[420px] border-l border-[var(--border)] shadow-2xl lg:relative lg:inset-auto lg:z-auto lg:w-[var(--side-w)] lg:max-w-none lg:shrink-0 lg:shadow-none"
      >
        {onStartResize && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整侧边追问宽度"
            title="拖动调整宽度，双击恢复默认"
            onMouseDown={(e) => {
              e.preventDefault();
              onStartResize(e.clientX);
            }}
            onDoubleClick={onResetWidth}
            className="group/resizer absolute top-0 -left-[3px] z-20 hidden h-full w-[7px] cursor-col-resize lg:block"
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
        {panelBody}
      </div>
    </>
  );
}
