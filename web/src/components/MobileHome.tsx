"use client";

import React, { useMemo, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  EyeOff,
  FileText,
  Folder,
  FolderKanban,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Smartphone,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type { BridgePeer, BridgeRoom, QuotaSnapshot, WorkspacePrefs } from "@/lib/types";
import { postJson, relTime } from "@/lib/api";
import { useProjectGroups } from "@/lib/useProjectGroups";
import { AgentAvatar } from "./AgentAvatar";
import { QuotaStrip } from "./QuotaStrip";
import { ContextMenu, type ContextMenuEntry } from "./ui/ContextMenu";

interface MobileHomeProps {
  rooms: BridgeRoom[];
  peers: BridgePeer[];
  workspacePrefs: WorkspacePrefs;
  quota?: QuotaSnapshot;
  onRefresh?: () => void;
  onSelectRoom: (id: string) => void;
  onSelectPeer: (id: string, peerObj?: BridgePeer) => void;
  onNewModal: (opts?: { cwd?: string; projectId?: string; tab?: "room" | "codex" | "antigravity" }) => void;
  onDeleteRoom: (id: string) => void;
  onDeletePeer: (peer: BridgePeer) => void;
  onRenameItem: (itemKey: string, currentTitle: string) => void;
  onWorkspaceAction: (payload: Record<string, unknown>, toast?: string) => Promise<void>;
  onOpenHiddenManager: () => void;
  onOpenRemote: () => void;
  onOpenSettings: () => void;
  onToast: (msg: string) => void;
}

export function MobileHome({
  rooms,
  peers,
  workspacePrefs,
  quota,
  onRefresh,
  onSelectRoom,
  onSelectPeer,
  onNewModal,
  onDeleteRoom,
  onDeletePeer,
  onRenameItem,
  onWorkspaceAction,
  onOpenHiddenManager,
  onOpenRemote,
  onOpenSettings,
  onToast,
}: MobileHomeProps) {
  const [dockTab, setDockTab] = useState<"rooms" | "projects">("rooms");
  const [clientTab, setClientTab] = useState<"all" | "antigravity" | "codex">("all");
  const [showArchived, setShowArchived] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [q, setQ] = useState("");
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<{
    open: boolean;
    x: number;
    y: number;
    items: ContextMenuEntry[];
  }>({ open: false, x: 0, y: 0, items: [] });

  const {
    sq,
    searchingRemote,
    hiddenSet,
    pinnedProjSet,
    pinnedItemSet,
    archivedItemSet,
    archivedCount,
    projectGroups,
  } = useProjectGroups({
    rooms,
    peers,
    workspacePrefs,
    filter: clientTab,
    query: q,
    showArchived,
  });

  const runningCount = rooms.filter((r) => r.status === "running").length;

  const filteredRooms = useMemo(() => {
    return rooms
      .filter((r) => {
        const itemKey = `room:${r.id}`;
        const isArch = archivedItemSet.has(itemKey);
        if (showArchived ? !isArch : isArch) return false;
        const proj = r.project || "未归类项目";
        if (!sq && !showArchived && hiddenSet.has(proj)) return false;
        if (
          sq &&
          !(r.title || "").toLowerCase().includes(sq) &&
          !proj.toLowerCase().includes(sq)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const ap = pinnedItemSet.has(`room:${a.id}`) ? 1 : 0;
        const bp = pinnedItemSet.has(`room:${b.id}`) ? 1 : 0;
        if (ap !== bp) return bp - ap;
        return (b.updatedAtMs || b.createdAtMs || 0) - (a.updatedAtMs || a.createdAtMs || 0);
      });
  }, [rooms, sq, showArchived, hiddenSet, pinnedItemSet, archivedItemSet]);

  const toggleFolder = (key: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const copyText = async (text: string, msg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(msg);
    } catch {
      onToast("复制失败");
    }
  };

  const copyMd = async (url: string, msg: string) => {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error();
      const md = await res.text();
      await navigator.clipboard.writeText(md);
      onToast(msg);
    } catch {
      onToast("导出失败");
    }
  };

  const openFolderMenu = (
    e: React.MouseEvent,
    proj: string,
    group: { cwd: string; projectId: string },
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const isPinned = pinnedProjSet.has(proj);
    setMenu({
      open: true,
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          id: "pin-proj",
          label: isPinned ? "取消置顶此项目" : "置顶此项目",
          icon: isPinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />,
          onClick: () =>
            onWorkspaceAction(
              { action: "togglePinProject", project: proj },
              isPinned ? `已取消置顶「${proj}」` : `已置顶项目「${proj}」`,
            ),
        },
        {
          id: "new-room-proj",
          label: "在此项目新建畅聊室",
          icon: <Plus className="h-4 w-4" />,
          onClick: () => onNewModal({ cwd: group.cwd, projectId: group.projectId, tab: "room" }),
        },
        { kind: "divider", id: "d1" },
        {
          id: "hide-proj",
          label: "隐藏此项目（不删文件）",
          icon: <EyeOff className="h-4 w-4" />,
          onClick: () =>
            onWorkspaceAction(
              { action: "hideProject", project: proj },
              `已隐藏「${proj}」，可随时恢复`,
            ),
        },
        {
          id: "manage-projs",
          label: "管理所有项目显示…",
          icon: <FolderKanban className="h-4 w-4" />,
          onClick: onOpenHiddenManager,
        },
      ],
    });
  };

  const openRoomMenu = (e: React.MouseEvent, r: BridgeRoom) => {
    e.preventDefault();
    e.stopPropagation();
    const itemKey = `room:${r.id}`;
    const isPinned = pinnedItemSet.has(itemKey);
    const isArch = archivedItemSet.has(itemKey);
    const copyChildren: Array<{ id: string; label: string; icon?: React.ReactNode; onClick: () => void }> = [
      {
        id: "copy-rid",
        label: "复制 Room ID",
        icon: <Copy className="h-3.5 w-3.5" />,
        onClick: () => copyText(r.id, "已复制 Room ID"),
      },
    ];
    if (r.codexThreadId) {
      copyChildren.push({
        id: "copy-resume",
        label: "复制 codex resume",
        icon: <Terminal className="h-3.5 w-3.5" />,
        onClick: () => copyText(`codex resume ${r.codexThreadId}`, "已复制 resume 命令"),
      });
    }
    copyChildren.push({
      id: "copy-md",
      label: "复制整场 Markdown",
      icon: <FileText className="h-3.5 w-3.5" />,
      onClick: () => copyMd(`/api/rooms/${encodeURIComponent(r.id)}/export.md`, "已复制 Markdown"),
    });
    setMenu({
      open: true,
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          id: "rename",
          label: "重命名",
          icon: <Pencil className="h-4 w-4" />,
          onClick: () => onRenameItem(itemKey, r.title),
        },
        {
          id: "pin",
          label: isPinned ? "取消置顶" : "置顶此对话",
          icon: isPinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />,
          onClick: () =>
            onWorkspaceAction(
              { action: "togglePinItem", itemKey },
              isPinned ? "已取消置顶" : "已置顶此对话",
            ),
        },
        { kind: "divider", id: "d1" },
        { id: "copy", label: "复制", icon: <Copy className="h-4 w-4" />, children: copyChildren },
        { kind: "divider", id: "d2" },
        {
          id: "archive",
          label: isArch ? "取消归档" : "归档",
          icon: isArch ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />,
          onClick: () =>
            onWorkspaceAction(
              { action: isArch ? "unarchiveItem" : "archiveItem", itemKey },
              isArch ? "已取消归档" : "已归档此畅聊室",
            ),
        },
        {
          id: "delete",
          label: "移入回收站",
          icon: <Trash2 className="h-4 w-4" />,
          danger: true,
          onClick: () => onDeleteRoom(r.id),
        },
      ],
    });
  };

  const openPeerMenu = (e: React.MouseEvent, p: BridgePeer) => {
    e.preventDefault();
    e.stopPropagation();
    const itemKey = `peer:${p.id}`;
    const isPinned = pinnedItemSet.has(itemKey);
    const isArch = archivedItemSet.has(itemKey) || Boolean(p.archived);
    const isCodex = p.client === "codex";
    const copyChildren: Array<{ id: string; label: string; icon?: React.ReactNode; onClick: () => void }> = [
      {
        id: "copy-id",
        label: "复制完整 Session ID",
        icon: <Copy className="h-3.5 w-3.5" />,
        onClick: () => copyText(p.sessionId, "已复制完整 ID"),
      },
    ];
    if (isCodex) {
      copyChildren.push({
        id: "copy-resume",
        label: "复制 codex resume",
        icon: <Terminal className="h-3.5 w-3.5" />,
        onClick: () => copyText(`codex resume ${p.sessionId}`, "已复制 resume 命令"),
      });
    }
    copyChildren.push({
      id: "copy-md",
      label: "复制对话 Markdown",
      icon: <FileText className="h-3.5 w-3.5" />,
      onClick: () => copyMd(`/api/sessions/${encodeURIComponent(p.id)}/export.md`, "已复制 Markdown"),
    });

    const items: ContextMenuEntry[] = [
      {
        id: "rename",
        label: "重命名",
        icon: <Pencil className="h-4 w-4" />,
        onClick: () => onRenameItem(itemKey, p.title),
      },
      {
        id: "pin",
        label: isPinned ? "取消置顶" : "置顶此对话",
        icon: isPinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />,
        onClick: () =>
          onWorkspaceAction(
            { action: "togglePinItem", itemKey },
            isPinned ? "已取消置顶" : "已置顶此对话",
          ),
      },
      { kind: "divider", id: "d1" },
      { id: "copy", label: "复制", icon: <Copy className="h-4 w-4" />, children: copyChildren },
    ];
    if (isCodex) {
      items.push({
        id: "open-codex",
        label: "在 Codex App 打开",
        icon: <ExternalLink className="h-4 w-4" />,
        onClick: () =>
          postJson(`/api/sessions/${encodeURIComponent(p.id)}/open-app`, {})
            .then(() => onToast("已唤起 Codex 桌面端"))
            .catch(() => onToast("唤起失败")),
      });
    }
    items.push(
      { kind: "divider", id: "d2" },
      {
        id: "archive",
        label: isArch ? "取消归档" : isCodex ? "归档（同步 Codex）" : "归档隐藏",
        icon: isArch ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />,
        onClick: () =>
          onWorkspaceAction(
            { action: isArch ? "unarchiveItem" : "archiveItem", itemKey },
            isArch ? "已取消归档" : "已归档此对话",
          ),
      },
    );
    if (isCodex) {
      items.push({
        id: "delete-codex",
        label: "永久删除（Codex）",
        icon: <Trash2 className="h-4 w-4" />,
        danger: true,
        onClick: () => onDeletePeer(p),
      });
    }
    setMenu({ open: true, x: e.clientX, y: e.clientY, items });
  };

  return (
    <div className="flex h-dvh flex-col bg-[var(--bg-sidebar)]">
      <div className="flex-1 overflow-y-auto px-5 pb-28 pt-5 space-y-4">
        {/* Top Row */}
        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <h1 className="text-[22px] font-bold tracking-[-0.02em] text-[var(--ink)]">
              Agent Bridge
            </h1>
            <p className="text-[12px] text-[var(--muted)]">
              {runningCount > 0
                ? `${runningCount} 个双端畅聊室进行中`
                : `${rooms.length} 个畅聊室 · ${peers.length} 个原厂会话`}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onOpenHiddenManager}
              title="管理项目显示"
              className={`flex h-9 w-9 items-center justify-center rounded-full border transition ${
                hiddenSet.size > 0
                  ? "border-[var(--ink)] bg-[var(--bg-surface)] text-[var(--ink)]"
                  : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)]"
              }`}
            >
              <FolderKanban className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onOpenRemote}
              title="手机扫码连接"
              className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink)]"
            >
              <Smartphone className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              title="设置"
              className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink)]"
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Dual Quota Pill Strip (Codex & Agy remaining %, zero-token) */}
        <QuotaStrip quota={quota} onRefreshed={onRefresh} onToast={onToast} />

        {/* Action Row: + 新建畅聊室 + Search Circle */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onNewModal({ tab: "room" })}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 py-2 text-[12.5px] font-medium text-[var(--ink)]"
          >
            <Plus className="h-3.5 w-3.5" />
            新建畅聊室
          </button>

          <div className="flex items-center gap-1.5">
            {hiddenSet.size > 0 && (
              <button
                type="button"
                onClick={onOpenHiddenManager}
                className="inline-flex h-9 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--ink-2)]"
              >
                <EyeOff className="h-3.5 w-3.5 text-[var(--muted)]" />
                {hiddenSet.size}
              </button>
            )}
            {archivedCount > 0 && (
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                className={`inline-flex h-9 items-center gap-1 rounded-full px-3 text-[12px] font-medium transition ${
                  showArchived
                    ? "bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
                    : "border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)]"
                }`}
              >
                <Archive className="h-3.5 w-3.5" />
                {archivedCount}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSearchOpen((v) => !v);
                if (searchOpen) setQ("");
              }}
              className={`flex h-9 w-9 items-center justify-center rounded-full transition ${
                searchOpen || q
                  ? "bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
                  : "bg-[var(--bg-card)] text-[var(--ink)]"
              }`}
            >
              <Search className="h-4 w-4" />
            </button>
          </div>
        </div>

        {searchOpen && (
          <div className="space-y-1">
            <div className="flex h-11 items-center gap-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5">
              <Search className="h-4 w-4 shrink-0 text-[var(--muted)]" />
              <input
                type="text"
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜索全部历史会话或项目…"
                className="w-full bg-transparent text-[15px] text-[var(--ink)] outline-none placeholder:text-[var(--muted)]"
              />
              {q && (
                <button
                  type="button"
                  onClick={() => setQ("")}
                  className="rounded-full p-1 text-[var(--muted)] hover:bg-[var(--bg-soft)]"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            {searchingRemote && (
              <div className="px-1 text-[11px] text-[var(--muted)]">正在检索全量历史数据库…</div>
            )}
          </div>
        )}

        {showArchived && (
          <div className="flex items-center justify-between rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] px-3.5 py-2 text-[12px]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink)]">
              <Archive className="h-3.5 w-3.5 text-[var(--muted)]" />
              正在查看已归档对话
            </span>
            <button
              type="button"
              onClick={() => setShowArchived(false)}
              className="text-[var(--muted)] hover:text-[var(--ink)]"
            >
              返回列表
            </button>
          </div>
        )}

        {/* TAB 1: Rooms Hub */}
        {dockTab === "rooms" ? (
          <div className="space-y-3.5">
            {filteredRooms.length === 0 ? (
              <div className="rounded-3xl bg-[var(--bg-surface)] p-8 text-center text-[13px] text-[var(--muted)]">
                {showArchived ? "暂无已归档畅聊室" : "暂无畅聊室，点上方「新建畅聊室」开始"}
              </div>
            ) : (
              filteredRooms.map((r, idx) => {
                const isRunning = r.status === "running";
                const isWaitingHuman = Boolean(r.waitingHuman);
                const isNeeds = Boolean(r.needsContinue);
                const isPinned = pinnedItemSet.has(`room:${r.id}`);
                const cardTheme = isWaitingHuman
                  ? "bg-amber-500/15 text-[var(--ink)] border border-amber-500/40"
                  : isRunning
                    ? "bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
                    : isNeeds
                      ? "bg-[var(--accent-soft)] text-[#161618]"
                      : idx === 0
                        ? "bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
                        : "bg-[var(--bg-card)] text-[var(--ink)]";
                const isDarkCard = cardTheme.includes("charcoal");
                const badgeText = isWaitingHuman
                  ? "待你确认"
                  : isRunning
                    ? "运行中"
                    : isNeeds
                      ? "待你继续"
                      : r.status === "error"
                        ? "中断报错"
                        : r.status === "paused"
                          ? "已暂停"
                          : "已就绪";

                return (
                  <div
                    key={r.id}
                    onClick={() => onSelectRoom(r.id)}
                    className={`flex w-full cursor-pointer flex-col gap-3 rounded-[24px] px-5 py-4 text-left transition active:scale-[0.99] ${cardTheme}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          isDarkCard
                            ? "bg-white/15 text-[var(--charcoal-fg)]"
                            : "bg-white text-[#161618]"
                        }`}
                      >
                        {isRunning && (
                          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-soft)]" />
                        )}
                        {isPinned && <Pin className="h-3 w-3" />}
                        {badgeText}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-[11.5px] opacity-65">
                          {r.project || "未归类"} · {r.turnCount || 0} 轮
                        </span>
                        <button
                          type="button"
                          onClick={(e) => openRoomMenu(e, r)}
                          title="更多操作"
                          className={`flex h-7 w-7 items-center justify-center rounded-full ${
                            isDarkCard ? "bg-white/10 text-white" : "bg-black/5 text-current"
                          }`}
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                    <div className="text-[16px] font-bold leading-snug">{r.title}</div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-current/15">
                      <div
                        className="h-full rounded-full bg-current/70"
                        style={{
                          width: `${Math.min(100, Math.max(18, (r.turnCount || 1) * 16))}%`,
                        }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        ) : (
          /* TAB 2: Unified Collapsible Project Folders (Rooms + Native Sessions) */
          <div className="space-y-3.5">
            <div className="flex gap-1.5">
              {(
                [
                  ["all", "全部"],
                  ["antigravity", "Antigravity"],
                  ["codex", "Codex"],
                ] as const
              ).map(([k, l]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setClientTab(k)}
                  className={`rounded-full px-3.5 py-1.5 text-[12px] transition ${
                    clientTab === k
                      ? "bg-[var(--charcoal)] font-semibold text-[var(--charcoal-fg)]"
                      : "border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)]"
                  }`}
                >
                  {l}
                </button>
              ))}
            </div>

            {projectGroups.length === 0 ? (
              <div className="rounded-3xl bg-[var(--bg-surface)] p-8 text-center text-[13px] text-[var(--muted)]">
                暂无匹配会话
              </div>
            ) : (
              projectGroups.map(([proj, group]) => {
                const collapsed = !sq && collapsedFolders.has(proj);
                const projPinned = pinnedProjSet.has(proj);
                return (
                  <div key={proj} className="space-y-2">
                    {/* Collapsible Project Folder Header */}
                    <div className="flex items-center justify-between gap-2 px-1">
                      <button
                        type="button"
                        onClick={() => toggleFolder(proj)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-[13.5px] font-bold text-[var(--ink)]"
                      >
                        {collapsed ? (
                          <ChevronRight className="h-4 w-4 shrink-0 text-[var(--muted)]" />
                        ) : (
                          <ChevronDown className="h-4 w-4 shrink-0 text-[var(--muted)]" />
                        )}
                        <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                        <span className="truncate">{proj}</span>
                        {projPinned && <Pin className="h-3 w-3 shrink-0 text-[var(--muted)]" />}
                        <span className="shrink-0 text-[12px] font-normal text-[var(--muted)]">
                          ({group.entries.length})
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => openFolderMenu(e, proj, group)}
                        title={`项目操作：${proj}`}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--muted)] active:bg-[var(--bg-soft)]"
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    </div>

                    {/* Folder Entries */}
                    {!collapsed && (
                      <div className="overflow-hidden rounded-[20px] bg-[var(--bg-surface)] divide-y divide-[var(--border)]">
                        {group.entries.map((entry) => {
                          const itemPinned = pinnedItemSet.has(entry.itemKey);
                          if (entry.kind === "room") {
                            const r = entry.room;
                            return (
                              <div
                                key={r.id}
                                onClick={() => onSelectRoom(r.id)}
                                className="flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-3 text-left active:bg-[var(--bg-soft)]"
                              >
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="line-clamp-1 text-[13.5px] font-semibold text-[var(--ink)]">
                                    {r.title}
                                  </div>
                                  <div className="flex items-center gap-1.5 text-[12px] text-[var(--muted)]">
                                    <span className="inline-flex items-center -space-x-1">
                                      <AgentAvatar agent="antigravity" size="xs" />
                                      <AgentAvatar agent="codex" size="xs" />
                                    </span>
                                    {itemPinned && <Pin className="h-3 w-3 shrink-0" />}
                                    <span>{r.status === "running" ? "对话中" : "双端"}</span>
                                    <span>·</span>
                                    <span>{r.turnCount || 0} 轮</span>
                                    <span>·</span>
                                    <span>{relTime(r.updatedAtMs || r.createdAtMs)}</span>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={(e) => openRoomMenu(e, r)}
                                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--muted)] active:bg-[var(--bg-soft)]"
                                >
                                  <MoreHorizontal className="h-4 w-4" />
                                </button>
                              </div>
                            );
                          }

                          const p = entry.peer;
                          const isRunning = p.state === "running";
                          return (
                            <div
                              key={p.id}
                              onClick={() => onSelectPeer(p.id, p)}
                              className="flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-3 text-left active:bg-[var(--bg-soft)]"
                            >
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="line-clamp-1 text-[13.5px] font-medium text-[var(--ink)]">
                                  {p.title}
                                </div>
                                <div className="flex items-center gap-1.5 text-[12px] text-[var(--muted)]">
                                  <AgentAvatar agent={p.client} size="xs" />
                                  {itemPinned && <Pin className="h-3 w-3 shrink-0" />}
                                  {isRunning && (
                                    <span
                                      title="正在思考输出中"
                                      className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-ink)]"
                                    />
                                  )}
                                  <span>
                                    {p.client === "antigravity" ? "Agy" : "Codex"}
                                    {isRunning ? " · 运行中" : ""}
                                  </span>
                                  <span>·</span>
                                  <span>{relTime(p.lastSeenMs)}</span>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={(e) => openPeerMenu(e, p)}
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--muted)] active:bg-[var(--bg-soft)]"
                              >
                                <MoreHorizontal className="h-4 w-4" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Floating Frosted Bottom Pill Dock */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(16px+env(safe-area-inset-bottom,0px))] flex justify-center">
        <div className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--bg-card)]/85 p-2 shadow-lg backdrop-blur-md">
          <button
            type="button"
            onClick={() => setDockTab("rooms")}
            className={`flex h-10 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-semibold transition ${
              dockTab === "rooms"
                ? "bg-[var(--bg-surface)] text-[var(--ink)] shadow-xs"
                : "text-[var(--muted)]"
            }`}
          >
            <MessageSquare className="h-4 w-4" />
            畅聊
          </button>
          <button
            type="button"
            onClick={() => setDockTab("projects")}
            className={`flex h-10 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-semibold transition ${
              dockTab === "projects"
                ? "bg-[var(--bg-surface)] text-[var(--ink)] shadow-xs"
                : "text-[var(--muted)]"
            }`}
          >
            <Folder className="h-4 w-4" />
            项目
          </button>
          <button
            type="button"
            onClick={() => onNewModal({ tab: "room" })}
            title="新建畅聊室"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Unified Floating Action Menu (inline Copy submenu on narrow mobile screens!) */}
      <ContextMenu
        open={menu.open}
        x={menu.x}
        y={menu.y}
        items={menu.items}
        onClose={() => setMenu((m) => ({ ...m, open: false }))}
      />
    </div>
  );
}
