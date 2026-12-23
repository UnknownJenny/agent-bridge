"use client";

import React, { useState } from "react";
import {
  Archive,
  ArchiveRestore,
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type {
  AgyRuntimeInfo,
  BridgeMode,
  BridgePeer,
  BridgeRoom,
  WorkspacePrefs,
} from "@/lib/types";
import { postJson, refreshAgyRuntime, updateAgyCli } from "@/lib/api";
import { Switch } from "./ui/Switch";

interface MoreDrawerProps {
  open: boolean;
  onClose: () => void;
  room: BridgeRoom | null;
  peer: BridgePeer | null;
  activeMode: BridgeMode;
  workspacePrefs: WorkspacePrefs;
  agyRuntime?: AgyRuntimeInfo | null;
  globalRequireApproval: boolean;
  mdPreview: boolean;
  fontSize: number;
  onRefreshState?: () => void;
  onToggleGlobalApproval: (v: boolean) => void;
  onToggleMdPreview: () => void;
  onChangeFontSize: (next: number) => void;
  onRenameItem: (itemKey: string, currentTitle: string) => void;
  onWorkspaceAction: (payload: Record<string, unknown>, toast?: string) => Promise<void>;
  onDeleteRoom: (id: string) => void;
  onDeletePeer: (peer: BridgePeer) => void;
  onToast?: (msg: string) => void;
}

export function MoreDrawer({
  open,
  onClose,
  room,
  peer,
  activeMode,
  workspacePrefs,
  agyRuntime,
  globalRequireApproval,
  mdPreview,
  fontSize,
  onRefreshState,
  onToggleGlobalApproval,
  onToggleMdPreview,
  onChangeFontSize,
  onRenameItem,
  onWorkspaceAction,
  onDeleteRoom,
  onDeletePeer,
  onToast,
}: MoreDrawerProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [agyBusy, setAgyBusy] = useState<"probe" | "update" | null>(null);
  const [agyNote, setAgyNote] = useState<string | null>(null);

  if (!open) return null;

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
        className="flex h-full w-full max-w-[360px] flex-col bg-[var(--bg-sidebar)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
          <span className="text-[14px] font-bold text-[var(--ink)]">会话详情与偏好</span>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)] hover:opacity-80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto space-y-4 p-4">
          {/* Reading Preferences */}
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-4 space-y-3">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
              阅读与审批
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[13.5px] text-[var(--ink-2)]">正文字号</span>
              <div className="flex items-center gap-1.5 rounded-full bg-[var(--bg-soft)] p-1">
                <button
                  type="button"
                  onClick={() => onChangeFontSize(Math.max(12, fontSize - 1))}
                  className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--ink)]"
                >
                  <Minus className="h-3 w-3" />
                </button>
                <span className="min-w-[34px] text-center text-[11.5px] font-semibold text-[var(--ink)]">
                  {fontSize}
                </span>
                <button
                  type="button"
                  onClick={() => onChangeFontSize(Math.min(20, fontSize + 1))}
                  className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--ink)]"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-[13.5px] text-[var(--ink-2)]">Markdown 渲染</span>
              <Switch
                checked={mdPreview}
                onChange={() => onToggleMdPreview()}
                ariaLabel="切换 Markdown 渲染"
              />
            </div>

            <div className="flex items-center justify-between">
              <span className="text-[13.5px] text-[var(--ink-2)]">全局转发人工审批</span>
              <Switch
                checked={globalRequireApproval}
                onChange={(v) => onToggleGlobalApproval(v)}
                accent
                ariaLabel="切换全局转发人工审批"
              />
            </div>
          </div>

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

          {/* Agy CLI Runtime & ACP Capability Awareness */}
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
                Antigravity CLI & ACP 能力
              </span>
              <span className="rounded-full bg-[var(--bg-soft)] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--ink)]">
                {agyRuntime?.version ? `v${agyRuntime.version}` : "未探测"}
              </span>
            </div>

            {agyRuntime?.previousVersion && agyRuntime.version && agyRuntime.previousVersion !== agyRuntime.version && (
              <div className="flex items-center gap-1.5 rounded-xl bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11px] font-medium text-[#161618]">
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                <span>
                  已检测到升级：v{agyRuntime.previousVersion} → v{agyRuntime.version}
                </span>
              </div>
            )}

            {agyRuntime?.capabilities && (
              <div className="flex flex-wrap gap-1">
                {(agyRuntime.capabilities.sessionCapabilities || []).map((cap) => (
                  <span
                    key={`s-${cap}`}
                    className="rounded-md bg-[var(--bg-soft)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-2)]"
                  >
                    session.{cap}
                  </span>
                ))}
                {(agyRuntime.capabilities.antigravityMeta || []).map((cap) => (
                  <span
                    key={`m-${cap}`}
                    className="rounded-md bg-[var(--bg-soft)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--muted)]"
                  >
                    {cap}
                  </span>
                ))}
              </div>
            )}

            {agyRuntime?.addedCapabilities && agyRuntime.addedCapabilities.length > 0 && (
              <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-sidebar)] px-2.5 py-1.5 text-[11px] text-[var(--ink)]">
                ✨ 新开放 ACP 能力：{agyRuntime.addedCapabilities.join(", ")}
              </div>
            )}

            {agyNote && (
              <div className="text-[11px] leading-relaxed text-[var(--muted)]">{agyNote}</div>
            )}

            <div className="grid grid-cols-2 gap-1.5 pt-0.5">
              <button
                type="button"
                disabled={agyBusy !== null}
                onClick={async () => {
                  setAgyBusy("probe");
                  setAgyNote(null);
                  try {
                    const res = await refreshAgyRuntime();
                    onRefreshState?.();
                    setAgyNote(
                      res.runtime?.version
                        ? `已刷新：v${res.runtime.version}（${res.runtime.capabilities?.sessionCapabilities?.length || 0} 项会话能力）`
                        : "探测完成",
                    );
                    onToast?.("已刷新 agy 能力快照");
                  } catch (e) {
                    setAgyNote(e instanceof Error ? e.message : "探测失败");
                  } finally {
                    setAgyBusy(null);
                  }
                }}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] py-1.5 text-[11.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)] disabled:opacity-45"
              >
                <RefreshCw className={`h-3 w-3 ${agyBusy === "probe" ? "animate-spin" : ""}`} />
                {agyBusy === "probe" ? "探测中…" : "探测能力"}
              </button>
              <button
                type="button"
                disabled={agyBusy !== null}
                onClick={async () => {
                  setAgyBusy("update");
                  setAgyNote(null);
                  try {
                    const res = await updateAgyCli();
                    onRefreshState?.();
                    if (res.upgraded) {
                      setAgyNote(`已升级：v${res.beforeVersion} → v${res.afterVersion}`);
                      onToast?.(`agy 已升级到 v${res.afterVersion}`);
                    } else {
                      setAgyNote(res.output || `当前已是最新 v${res.afterVersion || agyRuntime?.version || ""}`);
                      onToast?.("agy 已是最新版本");
                    }
                  } catch (e) {
                    const msg = e instanceof Error ? e.message : "更新失败";
                    setAgyNote(msg);
                    onToast?.(msg);
                  } finally {
                    setAgyBusy(null);
                  }
                }}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] py-1.5 text-[11.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)] disabled:opacity-45"
              >
                <Download className="h-3 w-3" />
                {agyBusy === "update" ? "更新中…" : "检查更新 agy"}
              </button>
            </div>
          </div>

          {/* Active Mode Summary */}
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
                当前协作模式
              </span>
              <span className="rounded-full bg-[var(--bg-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--ink-2)]">
                {activeMode.id}
              </span>
            </div>
            <div className="text-[13.5px] font-semibold text-[var(--ink)]">{activeMode.name}</div>
            {activeMode.shortDesc && (
              <p className="text-[12px] leading-relaxed text-[var(--muted)]">
                {activeMode.shortDesc}
              </p>
            )}
          </div>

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
