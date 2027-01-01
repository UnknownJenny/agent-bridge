"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerUpLeft,
  History,
  MessageSquarePlus,
  PenLine,
  Quote,
  RotateCcw,
} from "lucide-react";
import type {
  BridgeMessage,
  BridgePeer,
  BridgeRoom,
  CenterView,
  HandoffRecord,
  PendingElicitation,
  QuoteItem,
  TranscriptTurn,
} from "@/lib/types";
import { clockTime, fetchHandoffPreview, firstSummaryLine, relTime } from "@/lib/api";
import { getAgentBrand } from "@/lib/agents";
import { AgentAvatar } from "./AgentAvatar";
import { ElicitationCard } from "./ElicitationCard";
import { MarkdownView } from "./MarkdownView";
import { QuoteList } from "./QuoteCard";
import { ThinkingBlock } from "./ThinkingBlock";
import { TurnRail, type TurnRailItem } from "./TurnRail";

interface MessageStreamProps {
  room: BridgeRoom | null;
  peer: BridgePeer | null;
  turns: TranscriptTurn[];
  centerView: CenterView;
  pendingApprovals: BridgeMessage[];
  pendingElicitations?: PendingElicitation[];
  activeHandoff?: HandoffRecord | null;
  onJumpToPeer?: (peerId: string) => void;
  onElicitationResolved?: () => void;
  recentMessages: BridgeMessage[];
  peers: BridgePeer[];
  mdPreview: boolean;
  uiStyle?: "bridge" | "codex";
  onDecideApproval: (id: string, decision: "approve" | "reject", editedText?: string) => void;
  onSwitchToChat: () => void;
  onZoomImage: (src: string) => void;
  onQuote: (quote: QuoteItem) => void;
  onSideAsk: (quote: QuoteItem) => void;
  onReuseText?: (text: string) => void;
  onRecallRoomMessage?: (msgId: string, text: string) => Promise<void>;
  onAskOtherAgent?: (targetAgent: "codex" | "antigravity", quote: QuoteItem) => void;
  onRetryFailed?: () => void;
  onToast?: (msg: string) => void;
  hasMoreHistory?: boolean;
  remainingHistoryCount?: number;
  loadingMoreHistory?: boolean;
  onLoadMoreHistory?: () => void;
}

interface SelectionPopover {
  x: number;
  y: number;
  quote: QuoteItem;
}

interface SavedScroll {
  scrollTop: number;
  atBottom: boolean;
}

const SCROLL_STORAGE_KEY = "agent-bridge:scrollPositions";
const scrollCache = new Map<string, SavedScroll>();
let scrollCacheHydrated = false;

function hydrateScrollCache() {
  if (scrollCacheHydrated || typeof window === "undefined") return;
  scrollCacheHydrated = true;
  try {
    const raw = sessionStorage.getItem(SCROLL_STORAGE_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw) as Record<string, SavedScroll>;
    for (const [k, v] of Object.entries(obj || {})) {
      if (v && Number.isFinite(v.scrollTop)) {
        scrollCache.set(k, { scrollTop: v.scrollTop, atBottom: Boolean(v.atBottom) });
      }
    }
  } catch {}
}

function readSavedScroll(key: string): SavedScroll | undefined {
  hydrateScrollCache();
  return scrollCache.get(key);
}

function writeSavedScroll(key: string, pos: SavedScroll) {
  hydrateScrollCache();
  scrollCache.set(key, pos);
  if (scrollCache.size > 120) {
    const first = scrollCache.keys().next().value;
    if (first) scrollCache.delete(first);
  }
  try {
    const obj: Record<string, SavedScroll> = {};
    for (const [k, v] of scrollCache.entries()) obj[k] = v;
    sessionStorage.setItem(SCROLL_STORAGE_KEY, JSON.stringify(obj));
  } catch {}
}

function HandoffBanner({
  handoff,
  onJumpToPeer,
}: {
  handoff: HandoffRecord;
  onJumpToPeer?: (peerId: string) => void;
}) {
  const [preview, setPreview] = useState<string | null>(handoff.preview || null);
  const [loading, setLoading] = useState(false);

  const handleToggle = (e: React.SyntheticEvent<HTMLDetailsElement>) => {
    const isOpen = (e.currentTarget as HTMLDetailsElement).open;
    if (!isOpen || preview !== null || loading) return;
    setLoading(true);
    fetchHandoffPreview(handoff.targetSessionKey)
      .then((txt) => setPreview(txt || "（无预览内容）"))
      .catch(() => setPreview("（读取预览失败）"))
      .finally(() => setLoading(false));
  };

  return (
    <details
      onToggle={handleToggle}
      className="rounded-2xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-4 py-2.5 text-[12px] text-[var(--ink-2)]"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium text-[var(--ink)]">
        <span>
          已从 {handoff.sourceClient === "codex" ? "Codex" : "Antigravity"} 无损交接（
          {handoff.sourceTitle || handoff.sourcePeerId} · 第 {handoff.boundaryTurn}/
          {handoff.totalTurns} 轮 · {(handoff.byteLength / 1024).toFixed(1)} KB）
        </span>
        {onJumpToPeer && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              onJumpToPeer(handoff.sourcePeerId);
            }}
            className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-[11px] hover:bg-[var(--bg-soft)]"
          >
            查看源会话
          </button>
        )}
      </summary>
      <pre className="mt-2.5 max-h-60 overflow-auto whitespace-pre-wrap rounded-xl bg-[var(--bg-surface)] p-3 font-mono text-[11px] leading-relaxed text-[var(--ink-2)]">
        {loading ? "正在按需读取交接上下文…" : preview || ""}
      </pre>
    </details>
  );
}

function stripLegacyDoneTag(text?: string): string {
  if (!text) return "";
  return text
    .replace(/^[ \t]*\[DONE\][ \t]*$/gim, "")
    .replace(/\s*\[DONE\]\s*$/i, "")
    .trimEnd();
}

export function MessageStream({
  room,
  peer,
  turns,
  centerView,
  pendingApprovals,
  pendingElicitations = [],
  activeHandoff = null,
  onJumpToPeer,
  onElicitationResolved,
  recentMessages,
  peers,
  mdPreview,
  uiStyle = "bridge",
  onDecideApproval,
  onSwitchToChat,
  onZoomImage,
  onQuote,
  onSideAsk,
  onReuseText,
  onRecallRoomMessage,
  onAskOtherAgent,
  onRetryFailed,
  onToast,
  hasMoreHistory = false,
  remainingHistoryCount = 0,
  loadingMoreHistory = false,
  onLoadMoreHistory,
}: MessageStreamProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomAnchorRef = useRef<HTMLDivElement>(null);
  const pendingAnchorRef = useRef<{ id: string; top: number } | null>(null);
  const selectionBarRef = useRef<HTMLDivElement>(null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const [expandedLogIds, setExpandedLogIds] = useState<Set<string>>(new Set());
  const [approvalDrafts, setApprovalDrafts] = useState<Record<string, string>>({});
  const [logScope, setLogScope] = useState<"current" | "all">("current");
  const [selPop, setSelPop] = useState<SelectionPopover | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [activeRailId, setActiveRailId] = useState<string | null>(null);
  const prevLenRef = useRef(0);

  const turnRailItems = useMemo<TurnRailItem[]>(() => {
    if (centerView !== "chat") return [];
    if (room) {
      const msgs = room.messages || [];
      const out: TurnRailItem[] = [];
      for (let i = 0; i < msgs.length; i++) {
        const m = msgs[i];
        if (m.sender !== "user") continue;
        let replyText = "";
        for (let j = i + 1; j < msgs.length; j++) {
          if (msgs[j].sender === "user") break;
          if (msgs[j].sender !== "system" && msgs[j].text?.trim()) {
            replyText = msgs[j].text.trim();
          }
        }
        out.push({
          id: m.id,
          domId: `turn-${m.id}`,
          question: (m.text || "").trim(),
          answer: replyText,
          time: clockTime(m.createdAtMs) || undefined,
        });
      }
      return out;
    }
    if (peer) {
      const out: TurnRailItem[] = [];
      for (let i = 0; i < turns.length; i++) {
        const t = turns[i];
        if (t.role !== "user") continue;
        let replyText = "";
        for (let j = i + 1; j < turns.length; j++) {
          if (turns[j].role === "user") break;
          if (turns[j].text?.trim()) replyText = turns[j].text.trim();
        }
        out.push({
          id: `native-${i}`,
          domId: `turn-native-${i}`,
          question: (t.text || "").trim(),
          answer: replyText,
        });
      }
      return out;
    }
    return [];
  }, [uiStyle, centerView, room, peer, turns]);
  const restoredKeyRef = useRef("");
  const scrollSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const copyMessage = useCallback(
    async (key: string, text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopiedKey(key);
        onToast?.("已复制消息");
        setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
      } catch {
        onToast?.("复制失败");
      }
    },
    [onToast],
  );

  const inspectSelection = useCallback(() => {
    if (centerView !== "chat") {
      setSelPop(null);
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelPop(null);
      return;
    }
    const text = sel.toString().trim();
    if (text.length < 2) {
      setSelPop(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const common = range.commonAncestorContainer;
    const el = (common.nodeType === 1 ? common : common.parentElement) as HTMLElement | null;
    const host = el?.closest("[data-quote-source]") as HTMLElement | null;
    if (!host || !scrollRef.current?.contains(host)) {
      setSelPop(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelPop(null);
      return;
    }
    const source = host.dataset.quoteSource || "引用原文";
    const sender = host.dataset.quoteSender || "";
    const stepRaw = host.dataset.quoteStep;
    const turnStep = stepRaw ? Number(stepRaw) : null;
    const clampedX = Math.max(100, Math.min(window.innerWidth - 100, rect.left + rect.width / 2));
    const clampedY = Math.max(52, rect.top - 10);
    setSelPop({
      x: clampedX,
      y: clampedY,
      quote: {
        id: `q_${Date.now()}`,
        text: text.slice(0, 4000),
        source,
        sender,
        turnStep: Number.isFinite(turnStep) ? turnStep : null,
      },
    });
  }, [centerView]);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (selectionBarRef.current?.contains(e.target as Node)) return;
      setSelPop(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelPop(null);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const triggerSelectionAction = (kind: "quote" | "side") => {
    if (!selPop) return;
    const q = selPop.quote;
    setSelPop(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {}
    if (kind === "quote") onQuote(q);
    else onSideAsk(q);
  };

  const chatKey = room ? `room:${room.id}` : peer ? `peer:${peer.id}` : "";
  const msgCount = room ? room.messages.length : turns.length;

  // Reset restore marker when switching conversation or view
  useLayoutEffect(() => {
    restoredKeyRef.current = "";
    prevLenRef.current = 0;
    const el = scrollRef.current;
    if (el && (centerView === "overview" || centerView === "bridge")) {
      el.scrollTop = 0;
    }
  }, [chatKey, centerView]);

  // Restore last scroll position per conversation once messages are rendered;
  // only auto-scroll on genuinely new incoming messages when user is already at the bottom.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || centerView !== "chat" || !chatKey || msgCount === 0) return;

    if (restoredKeyRef.current !== chatKey) {
      const saved = readSavedScroll(chatKey);
      if (saved && !saved.atBottom) {
        const targetTop = Math.min(saved.scrollTop, Math.max(0, el.scrollHeight - el.clientHeight));
        el.scrollTop = targetTop;
        requestAnimationFrame(() => {
          const cur = scrollRef.current;
          if (cur && restoredKeyRef.current === chatKey) {
            cur.scrollTop = Math.min(saved.scrollTop, Math.max(0, cur.scrollHeight - cur.clientHeight));
          }
        });
      } else {
        el.scrollTop = el.scrollHeight;
      }
      restoredKeyRef.current = chatKey;
      prevLenRef.current = msgCount;
      return;
    }

    if (msgCount > prevLenRef.current) {
      const distToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (distToBottom < 140) {
        el.scrollTop = el.scrollHeight;
      }
    }
    prevLenRef.current = msgCount;
  }, [chatKey, centerView, msgCount]);

  useEffect(() => {
    return () => {
      if (scrollSaveTimerRef.current) clearTimeout(scrollSaveTimerRef.current);
    };
  }, []);

  const handleContainerScroll = () => {
    if (selPop) setSelPop(null);
    const el = scrollRef.current;
    if (!el || centerView !== "chat" || !chatKey || restoredKeyRef.current !== chatKey) return;
    const snap: SavedScroll = {
      scrollTop: el.scrollTop,
      atBottom: el.scrollHeight - el.scrollTop - el.clientHeight < 120,
    };
    // Update in-memory map immediately so instant conversation switches always remember exact position
    scrollCache.set(chatKey, snap);
    if (scrollSaveTimerRef.current) clearTimeout(scrollSaveTimerRef.current);
    scrollSaveTimerRef.current = setTimeout(() => {
      writeSavedScroll(chatKey, snap);
    }, 120);
  };

  const toggleTurn = (id: string) => {
    const anchorEl = document.getElementById(`turn-${id}`);
    if (anchorEl) {
      pendingAnchorRef.current = { id, top: anchorEl.getBoundingClientRect().top };
    }
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Preserve scroll anchor cleanly before paint (no phantom bottom padding, no fake bounce)
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    if (!anchor) return;
    pendingAnchorRef.current = null;
    const container = scrollRef.current;
    const afterEl = document.getElementById(`turn-${anchor.id}`);
    if (!container || !afterEl) return;
    const delta = afterEl.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) > 0.5) {
      container.scrollTop = Math.max(0, container.scrollTop + delta);
    }
  }, [collapsedIds]);

  // Numbered agent turns for rhythm bar & step labels
  const roomNumbered = useMemo(() => {
    if (!room) return [];
    let step = 0;
    return room.messages.map((m) => {
      const isAgent = m.sender === "codex" || m.sender === "antigravity";
      if (isAgent && !m.failed) step += 1;
      return { msg: m, step: isAgent && !m.failed ? step : null };
    });
  }, [room]);

  const agentOnlyTurns = useMemo(
    () => roomNumbered.filter((x) => x.step !== null),
    [roomNumbered],
  );

  const jumpToTurn = (id: string) => {
    if (centerView !== "chat") onSwitchToChat();
    setCollapsedIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setTimeout(() => {
      document.getElementById(`turn-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 40);
  };

  const peerLabel = (pid: string) => {
    const found = peers.find((p) => p.id === pid);
    if (found) return `${found.client === "antigravity" ? "Agy" : "Codex"} · ${found.title.slice(0, 18)}`;
    return pid === "user:workbench" ? "你" : pid;
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Sticky Mobile Turn Rhythm Bar (pinned cleanly right below header!) */}
      {room && centerView === "chat" && agentOnlyTurns.length > 0 && (
        <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-[var(--border)] bg-[var(--bg-sidebar)] px-4 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:hidden">
          {agentOnlyTurns.slice(-5).map(({ msg, step }, idx, arr) => {
            const isLatest = idx === arr.length - 1;
            return (
              <button
                key={msg.id}
                type="button"
                onClick={() => jumpToTurn(msg.id)}
                className={`flex min-w-[56px] flex-1 flex-col items-center justify-center rounded-[13px] py-1.5 transition ${
                  isLatest
                    ? "bg-[var(--accent-soft)] text-[#161618]"
                    : "border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink)]"
                }`}
              >
                <span className="text-[12px] font-bold leading-tight">
                  {String(step).padStart(2, "0")}
                </span>
                <span
                  className={`text-[10px] leading-tight ${
                    isLatest ? "text-[#161618]/75" : "text-[var(--muted)]"
                  }`}
                >
                  {msg.sender === "antigravity" ? "Agy" : "Cdx"}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Left-Edge Minimalist Turn Rail (inside chat area, never collides with side panels) */}
      {centerView === "chat" && (
        <TurnRail
          items={turnRailItems}
          activeId={activeRailId}
          onSelect={(domId) => {
            setActiveRailId(domId);
            document.getElementById(domId)?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
        />
      )}

      {/* Floating Selection Popover (引用 / 侧边追问) */}
      {selPop && (
        <div
          ref={selectionBarRef}
          style={{ left: selPop.x, top: selPop.y }}
          className="fixed z-50 flex -translate-x-1/2 -translate-y-full items-center gap-0.5 rounded-full bg-[var(--charcoal)] px-1.5 py-1 text-[12px] font-medium text-[var(--charcoal-fg)] shadow-xl"
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => triggerSelectionAction("quote")}
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 transition hover:bg-white/15"
          >
            <Quote className="h-3.5 w-3.5" />
            引用
          </button>
          <span className="h-3.5 w-px bg-white/20" />
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => triggerSelectionAction("side")}
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 transition hover:bg-white/15"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            侧边追问
          </button>
        </div>
      )}

      <div
        ref={scrollRef}
        onMouseUp={inspectSelection}
        onKeyUp={inspectSelection}
        onScroll={handleContainerScroll}
        className="flex-1 overflow-y-auto px-5 pt-6 pb-8 md:px-14 lg:px-24"
      >
        <div className="mx-auto flex w-full max-w-[740px] flex-col gap-7">
        {/* Cross-Harness Handoff Provenance Strip (lazy-loads preview on expand) */}
        {!room && activeHandoff && centerView === "chat" && (
          <HandoffBanner
            handoff={activeHandoff}
            onJumpToPeer={onJumpToPeer}
          />
        )}

        {/* Load Earlier History Trigger (for long native sessions & long live rooms) */}
        {centerView === "chat" && hasMoreHistory && onLoadMoreHistory && (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={onLoadMoreHistory}
              disabled={loadingMoreHistory}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-sidebar)] px-4 py-1.5 text-[12px] font-medium text-[var(--ink-2)] transition hover:border-[var(--border-strong)] hover:text-[var(--ink)] disabled:opacity-50"
            >
              <History className="h-3.5 w-3.5" />
              {loadingMoreHistory
                ? "正在加载更早历史…"
                : remainingHistoryCount > 0
                  ? `加载更早对话（还有 ${remainingHistoryCount} 条）`
                  : "加载更早对话"}
            </button>
          </div>
        )}

        {/* Pending Approvals (restrained monochrome + single sky-blue action) */}
        {pendingApprovals.map((ap) => {
          const val = approvalDrafts[ap.id] ?? ap.text;
          return (
            <div
              key={ap.id}
              className="rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-sidebar)] p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="inline-flex items-center gap-2 font-semibold text-[var(--ink)]">
                  <span className="h-2 w-2 rounded-full bg-[var(--accent-ink)]" />
                  待审批 · {peerLabel(ap.fromPeerId)} → {peerLabel(ap.toPeerId)}
                </span>
                <span className="text-[11px] text-[var(--muted)]">{ap.approvalReason || ""}</span>
              </div>
              <textarea
                rows={3}
                value={val}
                onChange={(e) => setApprovalDrafts((d) => ({ ...d, [ap.id]: e.target.value }))}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-3 text-[13px] text-[var(--ink)] outline-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => onDecideApproval(ap.id, "reject")}
                  className="rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 py-1.5 text-[12px] font-medium text-[var(--danger)] hover:bg-[var(--danger-soft)]"
                >
                  拒绝
                </button>
                <button
                  type="button"
                  onClick={() => onDecideApproval(ap.id, "approve", val)}
                  className="rounded-full bg-[var(--charcoal)] px-4 py-1.5 text-[12px] font-semibold text-[var(--charcoal-fg)] hover:opacity-85"
                >
                  放行发送
                </button>
              </div>
            </div>
          );
        })}

        {/* LIVE ROOM: OVERVIEW MODE (轻薄单行目录) */}
        {room && centerView === "overview" && (
          <div className="space-y-2.5">
            {room.lastAudit && (
              <details className="rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3.5 py-2 text-[12px]">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
                  <span className="font-medium text-[var(--ink)]">
                    {room.lastAudit.auditor === "codex" ? "Codex" : "Antigravity"} 复核结论：
                    <span
                      className={
                        room.lastAudit.verdict === "PASS"
                          ? "text-emerald-600 dark:text-emerald-400"
                          : room.lastAudit.verdict === "BLOCK"
                            ? "text-[var(--danger)]"
                            : "text-amber-600 dark:text-amber-400"
                      }
                    >
                      {room.lastAudit.verdict === "PASS"
                        ? "没问题"
                        : room.lastAudit.verdict === "BLOCK"
                          ? "发现关键问题"
                          : "发现潜在偏离"}
                    </span>
                  </span>
                  <span className="text-[11px] text-[var(--muted)]">
                    第 {room.lastAudit.turnCount || 0} 轮 · 点击展开
                  </span>
                </summary>
                <div className="mt-2 border-t border-[var(--border)] pt-2 text-[12px] text-[var(--ink-2)]">
                  <MarkdownView text={room.lastAudit.summary} />
                </div>
              </details>
            )}

            {room.plan?.items && room.plan.items.length > 0 && (
              <details className="rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3.5 py-2 text-[12px]">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
                  <span className="font-medium text-[var(--ink)]">
                    当前步骤进度（
                    {room.plan.items.filter((i) => i.status === "completed").length}/
                    {room.plan.items.length}）
                  </span>
                  <span className="text-[11px] text-[var(--muted)]">点击展开</span>
                </summary>
                <ul className="mt-2 space-y-1 border-t border-[var(--border)] pt-2 text-[12px]">
                  {room.plan.items.map((it, i) => (
                    <li
                      key={`${i}_${it.content.slice(0, 16)}`}
                      className={
                        it.status === "completed"
                          ? "text-[var(--muted)] line-through"
                          : "text-[var(--ink)]"
                      }
                    >
                      {it.status === "completed" ? "✓ " : it.status === "in_progress" ? "▸ " : "○ "}
                      {it.content}
                    </li>
                  ))}
                </ul>
              </details>
            )}

            <div className="text-[12px] text-[var(--muted)]">
              按流转顺序排列，点击任意一轮直接定位全文
            </div>
            {roomNumbered.filter((x) => x.msg.sender !== "system").length === 0 ? (
              <div className="py-16 text-center text-[13px] text-[var(--muted)]">暂无发言记录</div>
            ) : (
              roomNumbered
                .filter((x) => x.msg.sender !== "system")
                .map(({ msg, step }) => {
                  const isUser = msg.sender === "user";
                  const brand = getAgentBrand(msg.sender);
                  const cleanText = isUser ? msg.text || "" : stripLegacyDoneTag(msg.text);
                  const actCount = (msg.activities || []).length;
                  const actFailed = (msg.activities || []).filter((a) => a.status === "failed").length;
                  return (
                    <button
                      key={msg.id}
                      type="button"
                      onClick={() => jumpToTurn(msg.id)}
                      style={
                        isUser
                          ? undefined
                          : {
                              backgroundColor: brand.bubbleBg,
                              borderColor: brand.bubbleBorder,
                            }
                      }
                      className={`flex w-full items-center gap-3 rounded-2xl border px-4 py-3 text-left transition hover:border-[var(--border-strong)] ${
                        isUser ? "border-transparent bg-[var(--msg-user-bg)]" : ""
                      }`}
                    >
                      {isUser ? (
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-surface)] text-[11px] font-bold text-[var(--ink-2)]">
                          你
                        </span>
                      ) : (
                        <AgentAvatar agent={msg.sender} size="sm" />
                      )}
                      <span className="w-7 shrink-0 text-[12px] font-semibold tabular-nums text-[var(--muted)]">
                        {step ? String(step).padStart(2, "0") : "—"}
                      </span>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2 text-[12px]">
                          <span className="font-semibold text-[var(--ink)]">
                            {isUser ? "你" : brand.name}
                          </span>
                          {msg.failed && (
                            <span className="text-[11.5px] text-[var(--danger)]">已中断</span>
                          )}
                          <span className="text-[11.5px] text-[var(--muted)]">
                            {clockTime(msg.createdAtMs)} · {cleanText.length} 字
                            {actCount > 0 ? ` · ${actCount} 项操作` : ""}
                            {actFailed > 0 ? ` (${actFailed} 失败)` : ""}
                          </span>
                        </div>
                        <div className="chat-body-text truncate">
                          {firstSummaryLine(cleanText, 100)}
                        </div>
                      </div>
                      <ChevronRight className="h-4 w-4 shrink-0 text-[var(--muted)]" />
                    </button>
                  );
                })
            )}
          </div>
        )}

        {/* LIVE ROOM: FULL DIALOGUE MODE (对话) */}
        {room && centerView === "chat" && (
          <>
            {roomNumbered.length === 0 ? (
              <div className="mx-auto max-w-sm py-20 text-center space-y-2">
                <div className="text-[16px] font-bold text-[var(--ink)]">双端畅聊室已就绪</div>
                <p className="text-[13px] leading-relaxed text-[var(--muted)]">
                  在下方输入任务，Antigravity 与 Codex 将在这个项目目录内自主多轮接力对话。
                </p>
              </div>
            ) : (
              roomNumbered.map(({ msg, step }) => {
                if (msg.sender === "system") {
                  return (
                    <div
                      key={msg.id}
                      className="mx-auto max-w-[600px] rounded-full bg-[var(--bg-sidebar)] px-4 py-1.5 text-center text-[12px] text-[var(--muted)]"
                    >
                      {msg.text}
                    </div>
                  );
                }

                if (msg.sender === "user") {
                  const userSource = "你的发言";
                  return (
                    <div key={msg.id} id={`turn-${msg.id}`} className="group/msg flex justify-end">
                      <div
                        data-quote-source={userSource}
                        data-quote-sender="user"
                        className="user-msg-pill max-w-[85%] rounded-2xl rounded-br-[6px] bg-[var(--msg-user-bg)] px-4 py-3.5 md:max-w-[78%] md:px-5"
                      >
                        <div className="mb-1.5 flex items-center justify-between gap-3 text-[12px] text-[var(--muted)]">
                          <div className="flex items-center gap-2">
                            <span>
                              {msg.queued
                                ? "你 · 排队中（未送达）"
                                : msg.target === "interject"
                                  ? "你 · 排队追加"
                                  : msg.target === "antigravity"
                                    ? "你 → Agy"
                                    : msg.target === "codex"
                                      ? "你 → Codex"
                                      : "你"}
                            </span>
                            <span>·</span>
                            <span>{clockTime(msg.createdAtMs) || relTime(msg.createdAtMs)}</span>
                          </div>
                          <div className="flex items-center gap-0.5 opacity-75 transition md:opacity-0 md:group-hover/msg:opacity-100">
                            <button
                              type="button"
                              onClick={() => copyMessage(`ru_${msg.id}`, msg.text || "")}
                              title="复制消息"
                              className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                            >
                              {copiedKey === `ru_${msg.id}` ? (
                                <Check className="h-3.5 w-3.5 text-emerald-500" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                            {msg.queued && onRecallRoomMessage ? (
                              <button
                                type="button"
                                onClick={() => onRecallRoomMessage(msg.id, msg.text || "")}
                                title="撤回这条未送达的插话并放回输入框"
                                className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-[var(--danger)] hover:bg-[var(--danger-soft)]"
                              >
                                <CornerUpLeft className="h-3 w-3" />
                                撤回
                              </button>
                            ) : onReuseText ? (
                              <button
                                type="button"
                                onClick={() => onReuseText(msg.text || "")}
                                title="回填到输入框编辑重发"
                                className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                              >
                                <PenLine className="h-3.5 w-3.5" />
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() =>
                                onQuote({
                                  id: `q_${Date.now()}`,
                                  text: (msg.text || "").slice(0, 1500),
                                  source: userSource,
                                  sender: "user",
                                })
                              }
                              title="引用本条消息"
                              className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                            >
                              <Quote className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onSideAsk({
                                  id: `q_${Date.now()}`,
                                  text: (msg.text || "").slice(0, 1500),
                                  source: userSource,
                                  sender: "user",
                                })
                              }
                              title="侧边追问"
                              className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                            >
                              <MessageSquarePlus className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                        <QuoteList quotes={msg.quotes} className="mb-2.5" />
                        {msg.text && (
                          <MarkdownView text={msg.text} raw={!mdPreview} onZoomImage={onZoomImage} />
                        )}
                      </div>
                    </div>
                  );
                }

                const brand = getAgentBrand(msg.sender);
                const canCollapse = !msg.streaming;
                const isCollapsed = canCollapse && collapsedIds.has(msg.id);
                const displayText = stripLegacyDoneTag(msg.text);
                const msgSource = step ? `${brand.name} #${String(step).padStart(2, "0")}` : brand.name;

                return (
                  <div key={msg.id} id={`turn-${msg.id}`} className="group/msg flex items-start gap-3">
                    {/* External Left Agent App Avatar (also clickable to fold/unfold) */}
                    <div
                      onClick={() => canCollapse && toggleTurn(msg.id)}
                      className={`pt-0.5 ${canCollapse ? "cursor-pointer" : ""}`}
                    >
                      <AgentAvatar agent={msg.sender} size="md" streaming={Boolean(msg.streaming)} />
                    </div>

                    {/* External Name/Meta Row + Tinted Bubble */}
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div
                        onClick={() => canCollapse && toggleTurn(msg.id)}
                        className={`flex items-center justify-between gap-2 rounded-lg px-1 py-0.5 transition ${
                          canCollapse ? "cursor-pointer select-none hover:bg-[var(--bg-soft)]/60" : ""
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-2 text-[12px]">
                          <span className="font-semibold text-[var(--ink)]">
                            {brand.name}
                          </span>
                          {step && (
                            <span className="tabular-nums text-[var(--muted)]">
                              #{String(step).padStart(2, "0")}
                            </span>
                          )}
                          {msg.streaming && (
                            <span className="rounded-full bg-[var(--accent-light)] px-2 py-0.5 text-[12px] font-medium text-[var(--accent-ink)]">
                              思考输出中
                            </span>
                          )}
                          {msg.failed && (
                            <span className="font-medium text-[var(--danger)]">已中断</span>
                          )}
                          <span className="text-[var(--muted)]">
                            {clockTime(msg.createdAtMs) || relTime(msg.createdAtMs)}
                          </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {canCollapse && (
                            <div
                              className="flex items-center gap-0.5 opacity-80 transition md:opacity-0 md:group-hover/msg:opacity-100"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => copyMessage(`ra_${msg.id}`, msg.text || "")}
                                title="复制本轮内容"
                                className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] transition hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                              >
                                {copiedKey === `ra_${msg.id}` ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onQuote({
                                    id: `q_${Date.now()}`,
                                    text: (msg.text || "").slice(0, 1500),
                                    source: msgSource,
                                    sender: msg.sender,
                                    turnStep: step,
                                  })
                                }
                                title="引用本轮内容"
                                className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] transition hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                              >
                                <Quote className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onSideAsk({
                                    id: `q_${Date.now()}`,
                                    text: (msg.text || "").slice(0, 1500),
                                    source: msgSource,
                                    sender: msg.sender,
                                    turnStep: step,
                                  })
                                }
                                title="针对本轮发起侧边追问"
                                className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] transition hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                              >
                                <MessageSquarePlus className="h-3.5 w-3.5" />
                              </button>
                              {onAskOtherAgent && (msg.sender === "codex" || msg.sender === "antigravity") && !msg.failed && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onAskOtherAgent(
                                      msg.sender === "codex" ? "antigravity" : "codex",
                                      {
                                        id: `q_${Date.now()}`,
                                        text: (msg.text || "").slice(0, 1500),
                                        source: msgSource,
                                        sender: msg.sender,
                                        turnStep: step,
                                      },
                                    )
                                  }
                                  title={
                                    msg.sender === "codex"
                                      ? "引用并点名 @Gemini 回应"
                                      : "引用并点名 @Codex 回应"
                                  }
                                  className="inline-flex h-6 items-center rounded-full px-1.5 text-[11px] font-medium text-[var(--muted)] transition hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                                >
                                  {msg.sender === "codex" ? "@Gemini" : "@Codex"}
                                </button>
                              )}
                              {msg.failed && onRetryFailed && (
                                <button
                                  type="button"
                                  onClick={() => onRetryFailed()}
                                  title="重试本轮"
                                  className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--danger)] transition hover:bg-[var(--danger-soft)]"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          )}

                          {canCollapse && (
                            <span className="ml-1 inline-flex shrink-0 items-center gap-1 text-[12px] text-[var(--muted)] hover:text-[var(--ink)]">
                              {isCollapsed ? (
                                <>
                                  展开 <ChevronRight className="h-3.5 w-3.5" />
                                </>
                              ) : (
                                <>
                                  收起 <ChevronDown className="h-3.5 w-3.5" />
                                </>
                              )}
                            </span>
                          )}
                        </div>
                      </div>

                      <article
                        data-quote-source={msgSource}
                        data-quote-sender={msg.sender}
                        data-quote-step={step ?? undefined}
                        onClick={isCollapsed ? () => toggleTurn(msg.id) : undefined}
                        style={
                          msg.failed
                            ? undefined
                            : {
                                backgroundColor: brand.bubbleBg,
                                borderColor: brand.bubbleBorder,
                              }
                        }
                        className={`ai-msg-card rounded-2xl rounded-tl-[6px] border px-4 py-3.5 transition md:px-5 md:py-4 ${
                          msg.failed ? "border-[var(--danger)]/30 bg-[var(--danger-soft)]" : ""
                        } ${isCollapsed ? "cursor-pointer hover:border-[var(--border-strong)]" : ""}`}
                      >
                        {isCollapsed ? (
                          <div className="chat-body-text truncate">
                            {firstSummaryLine(displayText, 120)}
                          </div>
                        ) : (
                          <>
                            <ThinkingBlock
                              thought={msg.thought}
                              activities={msg.activities}
                              statusText={msg.statusText}
                              streaming={Boolean(msg.streaming)}
                              hasAnswer={Boolean(displayText && displayText.trim())}
                            />
                            {displayText && displayText.trim() ? (
                              <MarkdownView text={displayText} raw={!mdPreview} onZoomImage={onZoomImage} />
                            ) : msg.streaming ? null : (
                              <div className="text-[12.5px] text-[var(--muted)]">（无文字输出）</div>
                            )}
                            {canCollapse && displayText.length > 260 && (
                              <div className="mt-3 flex justify-end border-t border-[var(--border)]/60 pt-2">
                                <button
                                  type="button"
                                  onClick={() => toggleTurn(msg.id)}
                                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] text-[var(--muted)] transition hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                                >
                                  收起本轮 <ChevronDown className="h-3.5 w-3.5 rotate-180" />
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </article>
                    </div>
                  </div>
                );
              })
            )}
          </>
        )}

        {/* NATIVE PEER: CHAT TRANSCRIPT */}
        {!room && peer && centerView === "chat" && (
          <>
            {turns.length === 0 ? (
              <div className="mx-auto max-w-sm py-20 text-center space-y-2">
                <div className="text-[15px] font-semibold text-[var(--ink)]">暂无已落盘对话</div>
                <p className="text-[13px] text-[var(--muted)]">
                  在下方发一条消息即可开始，桌面端的新消息会自动同步到这里。
                </p>
              </div>
            ) : (
              turns.map((t, i) => {
                if (t.role === "user") {
                  const userSource = "你的发言";
                  return (
                    <div key={i} id={`turn-native-${i}`} className="group/msg flex justify-end">
                      <div
                        data-quote-source={userSource}
                        data-quote-sender="user"
                        className="user-msg-pill max-w-[85%] rounded-2xl rounded-br-[6px] bg-[var(--msg-user-bg)] px-4 py-3.5 md:max-w-[78%] md:px-5"
                      >
                        <div className="mb-1 flex items-center justify-end gap-0.5 opacity-75 transition md:opacity-0 md:group-hover/msg:opacity-100">
                          <button
                            type="button"
                            onClick={() => copyMessage(`pu_${i}`, t.text || "")}
                            title="复制消息"
                            className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                          >
                            {copiedKey === `pu_${i}` ? (
                              <Check className="h-3.5 w-3.5 text-emerald-500" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                            {onReuseText && (
                              <button
                                type="button"
                                onClick={() => onReuseText(t.text || "")}
                                title="回填到输入框编辑重发"
                                className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                              >
                                <PenLine className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                onQuote({
                                  id: `q_${Date.now()}`,
                                  text: (t.text || "").slice(0, 1500),
                                  source: userSource,
                                  sender: "user",
                                })
                              }
                            title="引用本条消息"
                            className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                          >
                            <Quote className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onSideAsk({
                                id: `q_${Date.now()}`,
                                text: (t.text || "").slice(0, 1500),
                                source: userSource,
                                sender: "user",
                              })
                            }
                            title="侧边追问"
                            className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                          >
                            <MessageSquarePlus className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <QuoteList quotes={t.quotes} className="mb-2.5" />
                        {t.text && (
                          <MarkdownView text={t.text} raw={!mdPreview} onZoomImage={onZoomImage} />
                        )}
                      </div>
                    </div>
                  );
                }
                const brand = getAgentBrand(peer.client);
                const turnSource = `${brand.name} · 原厂对话`;
                const nativeTurnId = `native-a-${i}`;
                const canCollapse = !t.streaming;
                const isCollapsed = canCollapse && collapsedIds.has(nativeTurnId);
                return (
                  <div
                    key={i}
                    id={`turn-${nativeTurnId}`}
                    className="group/msg flex items-start gap-3"
                  >
                    <div
                      onClick={() => canCollapse && toggleTurn(nativeTurnId)}
                      className={`pt-0.5 ${canCollapse ? "cursor-pointer" : ""}`}
                    >
                      <AgentAvatar
                        agent={peer.client}
                        size="md"
                        streaming={Boolean(t.streaming)}
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div
                        onClick={() => canCollapse && toggleTurn(nativeTurnId)}
                        className={`flex items-center justify-between gap-2 rounded-lg px-1 py-0.5 transition ${
                          canCollapse ? "cursor-pointer select-none hover:bg-[var(--bg-soft)]/60" : ""
                        }`}
                      >
                        <div className="flex items-center gap-2 text-[12px]">
                          <span className="font-semibold text-[var(--ink)]">{brand.name}</span>
                          {t.streaming && (
                            <span className="rounded-full bg-[var(--accent-light)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent-ink)]">
                              思考执行中
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          {!t.streaming && t.text && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="flex items-center gap-0.5 opacity-80 transition md:opacity-0 md:group-hover/msg:opacity-100"
                            >
                              <button
                                type="button"
                                onClick={() => copyMessage(`pa_${i}`, t.text || "")}
                                title="复制本条回复"
                                className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
                              >
                                {copiedKey === `pa_${i}` ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onQuote({
                                    id: `q_${Date.now()}`,
                                    text: (t.text || "").slice(0, 1500),
                                    source: turnSource,
                                    sender: peer.client,
                                  })
                                }
                                title="引用本条回复"
                                className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
                              >
                                <Quote className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onSideAsk({
                                    id: `q_${Date.now()}`,
                                    text: (t.text || "").slice(0, 1500),
                                    source: turnSource,
                                    sender: peer.client,
                                  })
                                }
                                title="针对本条发起侧边追问"
                                className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
                              >
                                <MessageSquarePlus className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                          {canCollapse && (
                            <span className="ml-1 inline-flex shrink-0 items-center gap-1 text-[12px] text-[var(--muted)] hover:text-[var(--ink)]">
                              {isCollapsed ? (
                                <>
                                  展开 <ChevronRight className="h-3.5 w-3.5" />
                                </>
                              ) : (
                                <>
                                  收起 <ChevronDown className="h-3.5 w-3.5" />
                                </>
                              )}
                            </span>
                          )}
                        </div>
                      </div>
                      <article
                        data-quote-source={turnSource}
                        data-quote-sender={peer.client}
                        onClick={isCollapsed ? () => toggleTurn(nativeTurnId) : undefined}
                        style={{
                          backgroundColor: brand.bubbleBg,
                          borderColor: brand.bubbleBorder,
                        }}
                        className={`ai-msg-card rounded-2xl rounded-tl-[6px] border px-4 py-3.5 transition md:px-5 md:py-4 ${
                          isCollapsed ? "cursor-pointer hover:border-[var(--border-strong)]" : ""
                        }`}
                      >
                        {isCollapsed ? (
                          <div className="chat-body-text truncate">
                            {firstSummaryLine(t.text || "", 120)}
                          </div>
                        ) : (
                          <>
                            <ThinkingBlock
                              thought={t.thought}
                              activities={t.activities}
                              statusText={t.statusText}
                              streaming={Boolean(t.streaming)}
                              hasAnswer={Boolean(t.text && t.text.trim())}
                            />
                            {t.text && t.text.trim() ? (
                              <MarkdownView text={t.text} raw={!mdPreview} onZoomImage={onZoomImage} />
                            ) : null}
                            {canCollapse && (t.text || "").length > 260 && (
                              <div className="mt-3 flex justify-end border-t border-[var(--border)]/60 pt-2">
                                <button
                                  type="button"
                                  onClick={() => toggleTurn(nativeTurnId)}
                                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] text-[var(--muted)] transition hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
                                >
                                  收起本轮 <ChevronDown className="h-3.5 w-3.5 rotate-180" />
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </article>
                    </div>
                  </div>
                );
              })
            )}
          </>
        )}

        {/* NATIVE PEER: MCP BRIDGE LOGS (传话) */}
        {!room && centerView === "bridge" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="inline-flex rounded-full bg-[var(--bg-soft)] p-0.5 text-[11.5px]">
                <button
                  type="button"
                  onClick={() => setLogScope("current")}
                  className={`rounded-full px-3 py-1 transition ${
                    logScope === "current"
                      ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)]"
                      : "text-[var(--muted)]"
                  }`}
                >
                  当前会话
                </button>
                <button
                  type="button"
                  onClick={() => setLogScope("all")}
                  className={`rounded-full px-3 py-1 transition ${
                    logScope === "all"
                      ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)]"
                      : "text-[var(--muted)]"
                  }`}
                >
                  全部传话
                </button>
              </div>
              <span className="text-[11.5px] text-[var(--muted)]">原厂 MCP 信箱记录</span>
            </div>

            {recentMessages
              .filter((m) => m.status !== "pending_approval")
              .filter(
                (m) =>
                  logScope === "all" ||
                  !peer ||
                  m.fromPeerId === peer.id ||
                  m.toPeerId === peer.id ||
                  (m.mentions || []).includes(peer.id),
              )
              .map((m) => {
                const open = expandedLogIds.has(m.id);
                return (
                  <div
                    key={m.id}
                    onClick={() =>
                      setExpandedLogIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(m.id)) next.delete(m.id);
                        else next.add(m.id);
                        return next;
                      })
                    }
                    className="cursor-pointer rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] px-4 py-3 space-y-1.5 transition hover:border-[var(--border-strong)]"
                  >
                    <div className="flex items-center justify-between gap-2 text-[12px]">
                      <span className="truncate font-semibold text-[var(--ink)]">
                        {peerLabel(m.fromPeerId)} → {peerLabel(m.toPeerId)}
                      </span>
                      <span className="shrink-0 text-[11px] text-[var(--muted)]">
                        {m.status} · {relTime(m.createdAtMs)}
                      </span>
                    </div>
                    {open ? (
                      <div className="pt-2 border-t border-[var(--border)]">
                        <MarkdownView text={m.text} raw={!mdPreview} onZoomImage={onZoomImage} />
                      </div>
                    ) : (
                      <div className="truncate text-[12.5px] text-[var(--muted)]">
                        {firstSummaryLine(m.text, 100)}
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        )}
        {/* Interactive ACP Elicitation Questions */}
        {centerView === "chat" &&
          pendingElicitations
            .filter((el) =>
              room
                ? el.scope === "room" && el.scopeId === room.id
                : peer
                  ? el.scope === "peer" && el.scopeId === peer.id
                  : false,
            )
            .map((el) => (
              <ElicitationCard
                key={el.id}
                item={el}
                onResolved={() => onElicitationResolved?.()}
                onToast={onToast}
              />
            ))}

        {msgCount > 0 && centerView === "chat" && (
          <div className="flex items-center justify-center gap-3 pt-1 opacity-45 select-none">
            <span className="h-px w-10 bg-[var(--border-strong)]" />
            <span className="text-[12px] text-[var(--muted)]">已到底部</span>
            <span className="h-px w-10 bg-[var(--border-strong)]" />
          </div>
        )}
        <div ref={bottomAnchorRef} className="h-1 shrink-0" />
      </div>
    </div>
    </div>
  );
}
