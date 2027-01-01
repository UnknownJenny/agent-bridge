"use client";

import React, { useEffect, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowRightLeft,
  BookOpen,
  Check,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Pencil,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type {
  BridgePeer,
  BridgeRoom,
  WorkspacePrefs,
} from "@/lib/types";
import { NativeHistoryActions } from "./NativeHistoryActions";
import { handoffSession, postJson } from "@/lib/api";

interface MoreDrawerProps {
  open: boolean;
  onClose: () => void;
  room: BridgeRoom | null;
  peer: BridgePeer | null;
  workspacePrefs: WorkspacePrefs;
  onRenameItem: (itemKey: string, currentTitle: string) => void;
  onWorkspaceAction: (payload: Record<string, unknown>, toast?: string) => Promise<void>;
  onDeleteRoom: (id: string) => void;
  onDeletePeer: (peer: BridgePeer) => void;
  onToast?: (msg: string) => void;
  onHistoryChanged: (sessionKey?: string) => Promise<void>;
  onOpenRoomTool?: (tool: "rules" | "audit" | "fresh") => void;
  onHandoffCreated?: (targetSessionKey: string, targetClient: "codex" | "antigravity") => Promise<void>;
}

export function MoreDrawer({
  open,
  onClose,
  room,
  peer,
  workspacePrefs,
  onRenameItem,
  onWorkspaceAction,
  onDeleteRoom,
  onDeletePeer,
  onToast,
  onHistoryChanged,
  onOpenRoomTool,
  onHandoffCreated,
}: MoreDrawerProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [handoffTarget, setHandoffTarget] = useState<"codex" | "antigravity">("codex");
  const [handoffNote, setHandoffNote] = useState("");
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [drawerWidth, setDrawerWidth] = useState(360);
  const [resizingDrawer, setResizingDrawer] = useState(false);

  useEffect(() => {
    try {
      const saved = parseInt(localStorage.getItem("agent-bridge:moreDrawerWidth") || "", 10);
      if (saved >= 300 && saved <= 640) setDrawerWidth(saved);
    } catch {}
  }, []);

  const startResizeDrawer = (startX: number) => {
    const startW = drawerWidth;
    setResizingDrawer(true);
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    let latest = startW;
    const onMove = (ev: MouseEvent) => {
      const maxW = Math.min(640, Math.max(340, window.innerWidth - 40));
      latest = Math.max(300, Math.min(maxW, Math.round(startW - (ev.clientX - startX))));
      setDrawerWidth(latest);
    };
    const onUp = () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      setResizingDrawer(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      try {
        localStorage.setItem("agent-bridge:moreDrawerWidth", String(latest));
      } catch {}
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  useEffect(() => {
    if (peer) {
      setHandoffTarget(peer.client === "codex" ? "antigravity" : "codex");
      setHandoffNote("");
    }
  }, [peer?.id, peer?.client]);

  if (!open) return null;

  const handleHandoff = async () => {
    if (!peer) return;
    setHandoffBusy(true);
    try {
      const res = await handoffSession(peer.id, {
        targetClient: handoffTarget,
        note: handoffNote.trim() || undefined,
      });
      onToast?.(
        `已无损交接至 ${handoffTarget === "codex" ? "Codex" : "Antigravity"}（打包 ${Math.round((res.handoff?.byteLength || 0) / 1024 * 10) / 10} KB）`,
      );
      if (onHandoffCreated) {
        await onHandoffCreated(res.sessionKey, handoffTarget);
      } else {
        await onHistoryChanged(res.sessionKey);
      }
      onClose();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "交接失败");
    } finally {
      setHandoffBusy(false);
    }
  };

  const copyText = async (key: string, text: string, label = "已复制") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onToast?.(label);
      setTimeout(() => setCopiedKey(null), 1400);
    } catch {}
  };

  const copyMarkdown = async (key: string, url: string, label: string) => {
    try {
      const res = await fetch(url);
      const md = await res.text();
      await copyText(key, md, label);
    } catch {}
  };

  const archivedSet = new Set(workspacePrefs.archivedItems || []);
  const roomKey = room ? `room:${room.id}` : "";
  const peerKey = peer ? `peer:${peer.id}` : "";
  const isRoomArchived = room ? archivedSet.has(roomKey) : false;
  const isPeerArchived = peer ? archivedSet.has(peerKey) || Boolean(peer.archived) : false;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/20 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        style={{ width: `min(92vw, ${drawerWidth}px)` }}
        className={`relative flex h-full flex-col bg-[var(--bg-sidebar)] shadow-2xl ${
          resizingDrawer ? "" : "transition-[width] duration-150"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left drag resize handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整详情抽屉宽度"
          title="拖动调整宽度（双击还原默认）"
          onMouseDown={(e) => {
            e.preventDefault();
            startResizeDrawer(e.clientX);
          }}
          onDoubleClick={() => {
            setDrawerWidth(360);
            try {
              localStorage.setItem("agent-bridge:moreDrawerWidth", "360");
            } catch {}
          }}
          className="group/resizer absolute top-0 -left-[4px] z-20 h-full w-[9px] cursor-col-resize"
        >
          <div
            className={`mx-auto h-full w-[2px] transition-colors ${
              resizingDrawer
                ? "bg-[var(--accent-ink)]"
                : "bg-transparent group-hover/resizer:bg-[var(--border-strong)]"
            }`}
          />
        </div>
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
          <span className="text-[14px] font-bold text-[var(--ink)]">当前会话详情</span>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)] hover:opacity-80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto space-y-4 p-4">
          {!room && peer && ["codex", "antigravity"].includes(peer.client) && (
            <>
              <NativeHistoryActions
                key={peer.id}
                sessionKey={peer.id}
                onToast={onToast}
                onChanged={onHistoryChanged}
              />

              {/* Cross-Harness Handoff Card */}
              <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-4 space-y-3 text-[12.5px]">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--ink)]">
                  <ArrowRightLeft className="h-3.5 w-3.5" />
                  跨 Agent 无损交接
                </div>
                <p className="text-[11.5px] leading-relaxed text-[var(--muted)]">
                  保留首轮目标锚点、近期完整轮次与省略索引（≤16 KB 纯规则打包），新建独立目标会话继续推进，不污染原对话。
                </p>
                <div className="flex gap-1.5">
                  {(["codex", "antigravity"] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setHandoffTarget(t)}
                      className={`flex-1 rounded-xl border py-1.5 text-[12px] font-medium transition ${
                        handoffTarget === t
                          ? "border-[var(--charcoal)] bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
                          : "border-[var(--border)] bg-[var(--bg-sidebar)] text-[var(--ink-2)] hover:bg-[var(--bg-soft)]"
                      }`}
                    >
                      交给 {t === "codex" ? "Codex" : "Antigravity"}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={handoffNote}
                  onChange={(e) => setHandoffNote(e.target.value)}
                  placeholder="可选交接说明（例如：继续修复测试并提交）"
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-1.5 text-[12px] text-[var(--ink)] outline-none focus:border-[var(--ink-2)]"
                />
                <button
                  type="button"
                  disabled={handoffBusy}
                  onClick={() => void handleHandoff()}
                  className="w-full rounded-xl bg-[var(--charcoal)] py-2 text-[12px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-90 disabled:opacity-40"
                >
                  {handoffBusy ? "正在打包并创建目标会话…" : "一键无损交接"}
                </button>
              </div>
            </>
          )}

          {/* Clean Room Tools Entry Card (each opens a dedicated configurable modal!) */}
          {room && onOpenRoomTool && (
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-2 space-y-1">
              {(() => {
                const ruleCount = String(room.memory || "")
                  .split(/\r?\n/)
                  .map((l) => l.replace(/^\s*[-*•]\s*/, "").trim())
                  .filter(Boolean).length;
                const modeText = room.memoryMode === "every_turn" ? "每轮提醒" : "改动提醒";
                const auditLabel = room.lastAudit
                  ? room.lastAudit.verdict === "PASS"
                    ? "上次：没问题"
                    : room.lastAudit.verdict === "BLOCK"
                      ? "上次：有关键问题"
                      : "上次：有偏离"
                  : "可选 AI 与检查重点";
                return (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenRoomTool("rules");
                      }}
                      className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-[var(--bg-sidebar)]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <BookOpen className="h-4 w-4 shrink-0 text-[var(--ink-2)]" />
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-[var(--ink)]">
                            重要要求（别忘了）
                          </div>
                          <div className="truncate text-[11px] text-[var(--muted)]">
                            {ruleCount > 0 ? `已设 ${ruleCount} 条 · ${modeText}` : "设置约束与提醒频率"}
                          </div>
                        </div>
                      </div>
                      <ChevronRight className="h-4 w-4 shrink-0 text-[var(--muted)]" />
                    </button>

                    <button
                      type="button"
                      disabled={(room.turnCount || 0) === 0}
                      onClick={() => {
                        onClose();
                        onOpenRoomTool("audit");
                      }}
                      className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-[var(--bg-sidebar)] disabled:opacity-40"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--ink-2)]" />
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-[var(--ink)]">
                            让另一个 AI 帮忙复核
                          </div>
                          <div className="truncate text-[11px] text-[var(--muted)]">
                            {auditLabel}
                          </div>
                        </div>
                      </div>
                      <ChevronRight className="h-4 w-4 shrink-0 text-[var(--muted)]" />
                    </button>

                    <button
                      type="button"
                      disabled={(room.turnCount || 0) === 0}
                      onClick={() => {
                        onClose();
                        onOpenRoomTool("fresh");
                      }}
                      className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-[var(--bg-sidebar)] disabled:opacity-40"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Sparkles className="h-4 w-4 shrink-0 text-[var(--ink-2)]" />
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-[var(--ink)]">
                            带进度开新对话
                          </div>
                          <div className="truncate text-[11px] text-[var(--muted)]">
                            自定标题、发言方与继承项，旧对话保留
                          </div>
                        </div>
                      </div>
                      <ChevronRight className="h-4 w-4 shrink-0 text-[var(--muted)]" />
                    </button>
                  </>
                );
              })()}
            </div>
          )}
          {/* Room Archive & Full Resume IDs */}
          {room && (
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
                  畅聊室归档与完整 ID
                </span>
                <button
                  type="button"
                  onClick={() => onRenameItem(roomKey, room.title)}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-[var(--muted)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
                >
                  <Pencil className="h-3 w-3" />
                  重命名
                </button>
              </div>

              <div className="space-y-2.5 text-[12px]">
                <div className="space-y-1">
                  <div className="text-[11px] text-[var(--muted)]">工作目录</div>
                  <div className="break-all rounded-xl bg-[var(--bg-sidebar)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--ink)] select-all">
                    {room.cwd || room.project || "-"}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
                    <span>Codex Thread ID</span>
                    {room.codexThreadId && (
                      <button
                        type="button"
                        onClick={() => copyText("cid", room.codexThreadId!, "已复制完整 Codex ID")}
                        className="inline-flex items-center gap-1 text-[var(--ink-2)] hover:text-[var(--ink)]"
                      >
                        {copiedKey === "cid" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        复制
                      </button>
                    )}
                  </div>
                  <div className="break-all rounded-xl bg-[var(--bg-sidebar)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--ink)] select-all">
                    {room.codexThreadId || "待首轮生成"}
                  </div>
                  {room.codexThreadId && (
                    <button
                      type="button"
                      onClick={() =>
                        copyText("resume", `codex resume ${room.codexThreadId}`, "已复制 codex resume 命令")
                      }
                      className="inline-flex items-center gap-1 rounded-lg bg-[var(--bg-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-2)] hover:opacity-80"
                    >
                      {copiedKey === "resume" ? <Check className="h-3 w-3" /> : <Terminal className="h-3 w-3" />}
                      复制 codex resume 命令
                    </button>
                  )}
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
                    <span>Antigravity Session ID</span>
                    {room.agySessionId && (
                      <button
                        type="button"
                        onClick={() => copyText("aid", room.agySessionId!, "已复制完整 Agy ID")}
                        className="inline-flex items-center gap-1 text-[var(--ink-2)] hover:text-[var(--ink)]"
                      >
                        {copiedKey === "aid" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        复制
                      </button>
                    )}
                  </div>
                  <div className="break-all rounded-xl bg-[var(--bg-sidebar)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--ink)] select-all">
                    {room.agySessionId || "待首轮生成"}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-1.5 border-t border-[var(--border)] pt-2.5">
                <button
                  type="button"
                  onClick={() =>
                    copyMarkdown(
                      "md",
                      `/api/rooms/${encodeURIComponent(room.id)}/export.md`,
                      "已复制整场 Markdown",
                    )
                  }
                  className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] py-1.5 text-[11.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)]"
                >
                  {copiedKey === "md" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  复制 MD
                </button>
                <a
                  href={`/api/rooms/${encodeURIComponent(room.id)}/export.md`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] py-1.5 text-[11.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)]"
                >
                  <Download className="h-3.5 w-3.5" />
                  导出
                </a>
                <button
                  type="button"
                  onClick={() => {
                    if (room.archivePath) {
                      postJson("/api/open-path", { path: room.archivePath }).catch(() => {});
                    }
                  }}
                  className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] py-1.5 text-[11.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)]"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Finder
                </button>
              </div>
            </div>
          )}

          {/* Native Peer Actionable Metadata (Full Session ID + Quick Native Actions) */}
          {!room && peer && (
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
                  原厂会话信息 · {peer.client === "antigravity" ? "Antigravity" : "Codex"}
                </span>
                <button
                  type="button"
                  onClick={() => onRenameItem(peerKey, peer.title)}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-[var(--muted)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
                >
                  <Pencil className="h-3 w-3" />
                  重命名
                </button>
              </div>

              <div className="space-y-2.5 text-[12px]">
                {/* Full Unwrapped Session ID */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
                    <span>完整 Session ID</span>
                    <button
                      type="button"
                      onClick={() => copyText("pid", peer.sessionId, "已复制完整 Session ID")}
                      className="inline-flex items-center gap-1 font-medium text-[var(--ink-2)] hover:text-[var(--ink)]"
                    >
                      {copiedKey === "pid" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      {copiedKey === "pid" ? "已复制" : "复制 ID"}
                    </button>
                  </div>
                  <div className="break-all rounded-xl bg-[var(--bg-sidebar)] px-2.5 py-2 font-mono text-[11.5px] leading-snug text-[var(--ink)] select-all">
                    {peer.sessionId}
                  </div>
                </div>

                {/* Full Project Path */}
                {(peer.cwd || peer.project) && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
                      <span>项目路径</span>
                      {peer.cwd && (
                        <button
                          type="button"
                          onClick={() => copyText("pcwd", peer.cwd!, "已复制项目路径")}
                          className="inline-flex items-center gap-1 font-medium text-[var(--ink-2)] hover:text-[var(--ink)]"
                        >
                          {copiedKey === "pcwd" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          复制路径
                        </button>
                      )}
                    </div>
                    <div className="break-all rounded-xl bg-[var(--bg-sidebar)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--ink)] select-all">
                      {peer.cwd || peer.project}
                    </div>
                  </div>
                )}
              </div>

              {/* Actionable Quick Buttons */}
              <div className="grid grid-cols-2 gap-1.5 border-t border-[var(--border)] pt-2.5">
                {peer.client === "codex" ? (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        copyText("presume", `codex resume ${peer.sessionId}`, "已复制 codex resume 命令")
                      }
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] py-2 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)]"
                    >
                      {copiedKey === "presume" ? <Check className="h-3.5 w-3.5" /> : <Terminal className="h-3.5 w-3.5" />}
                      复制 resume
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        postJson(`/api/sessions/${encodeURIComponent(peer.id)}/open-app`, {})
                          .then(() => onToast?.("已唤起 Codex 桌面端"))
                          .catch(() => onToast?.("唤起失败"))
                      }
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] py-2 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      打开 Codex
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        peer.brainDir &&
                        postJson("/api/open-path", { path: peer.brainDir })
                          .then(() => onToast?.("已在 Finder 打开日志目录"))
                          .catch(() => onToast?.("日志目录不存在"))
                      }
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] py-2 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)]"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      日志目录
                    </button>
                    {peer.source === "cli" && (
                      <button
                        type="button"
                        onClick={() =>
                          copyText("agyresume", `agy --resume ${peer.sessionId}`, "已复制 agy --resume 命令")
                        }
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] py-2 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)]"
                      >
                        {copiedKey === "agyresume" ? <Check className="h-3.5 w-3.5" /> : <Terminal className="h-3.5 w-3.5" />}
                        复制 resume
                      </button>
                    )}
                  </>
                )}

                <button
                  type="button"
                  onClick={() =>
                    copyMarkdown(
                      "pmd",
                      `/api/sessions/${encodeURIComponent(peer.id)}/export.md`,
                      "已复制对话 Markdown",
                    )
                  }
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] py-2 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)]"
                >
                  {copiedKey === "pmd" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  复制 MD
                </button>

                {peer.cwd && (
                  <button
                    type="button"
                    onClick={() =>
                      postJson("/api/open-path", { path: peer.cwd })
                        .then(() => onToast?.("已在 Finder 打开项目"))
                        .catch(() => onToast?.("目录不存在"))
                    }
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] py-2 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)]"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    项目目录
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Archive & Delete Actions */}
          {(room || peer) && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  const itemKey = room ? roomKey : peerKey;
                  const archived = room ? isRoomArchived : isPeerArchived;
                  onWorkspaceAction(
                    { action: archived ? "unarchiveItem" : "archiveItem", itemKey },
                    archived ? "已取消归档" : "已归档此对话",
                  );
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] py-2.5 text-[12.5px] font-medium text-[var(--ink)] transition hover:bg-[var(--bg-soft)]"
              >
                {(room ? isRoomArchived : isPeerArchived) ? (
                  <>
                    <ArchiveRestore className="h-3.5 w-3.5" />
                    取消归档（恢复到列表）
                  </>
                ) : (
                  <>
                    <Archive className="h-3.5 w-3.5" />
                    {peer?.client === "codex" ? "归档对话（同步 Codex 原厂）" : "归档对话"}
                  </>
                )}
              </button>

              {room && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onDeleteRoom(room.id);
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] py-2.5 text-[12.5px] font-medium text-[var(--danger)] transition hover:bg-[var(--danger-soft)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  移入回收站（.trash 可恢复）
                </button>
              )}

              {!room && peer?.client === "codex" && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onDeletePeer(peer);
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] py-2.5 text-[12.5px] font-medium text-[var(--danger)] transition hover:bg-[var(--danger-soft)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  永久删除（Codex 原厂）
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
