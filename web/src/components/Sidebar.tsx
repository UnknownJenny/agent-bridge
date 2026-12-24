"use client";

import React, { useState } from "react";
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
  FolderOpen,
  Moon,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Sun,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type { BridgePeer, BridgeRoom, QuotaSnapshot, SidebarFilter, WorkspacePrefs } from "@/lib/types";
import { postJson, relTime } from "@/lib/api";
import { useProjectGroups } from "@/lib/useProjectGroups";
import { AgentAvatar } from "./AgentAvatar";
import { QuotaStrip } from "./QuotaStrip";
import { ContextMenu, type ContextMenuEntry } from "./ui/ContextMenu";

interface SidebarProps {
  rooms: BridgeRoom[];
  peers: BridgePeer[];
  workspacePrefs: WorkspacePrefs;
  quota?: QuotaSnapshot;
  connected: boolean;
  selectedRoomId: string | null;
  selectedPeerId: string | null;
  filter: SidebarFilter;
  theme: "light" | "dark";
  onFilterChange: (f: SidebarFilter) => void;
  onSelectRoom: (id: string) => void;
  onSelectPeer: (id: string, peerObj?: BridgePeer) => void;
  onNewModal: (opts?: { cwd?: string; projectId?: string; tab?: "room" | "codex" | "antigravity" }) => void;
  onDeleteRoom: (id: string) => void;
  onDeletePeer: (peer: BridgePeer) => void;
  onRenameItem: (itemKey: string, currentTitle: string) => void;
  onWorkspaceAction: (payload: Record<string, unknown>, toast?: string) => Promise<void>;
  onOpenHiddenManager: () => void;
  onRefresh: () => void;
  onOpenRemote: () => void;
  onToggleTheme: () => void;
  onToast: (msg: string) => void;
}

export function Sidebar({
  rooms,
  peers,
  workspacePrefs,
  quota,
  connected,
  selectedRoomId,
  selectedPeerId,
  filter,
  theme,
  onFilterChange,
  onSelectRoom,
  onSelectPeer,
  onNewModal,
  onDeleteRoom,
  onDeletePeer,
  onRenameItem,
  onWorkspaceAction,
  onOpenHiddenManager,
  onRefresh,
  onOpenRemote,
  onToggleTheme,
  onToast,
}: SidebarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [spinning, setSpinning] = useState(false);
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
    filter,
    query,
    showArchived,
  });

  const toggleFolder = (key: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleRefresh = () => {
    setSpinning(true);
    onRefresh();
    setTimeout(() => setSpinning(false), 600);
  };

  const copyText = async (text: string, msg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(msg);
    } catch {
      onToast("复制失败");
    }
  };

  const copyMarkdownFrom = async (url: string, msg: string) => {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error();
      const md = await res.text();
      await navigator.clipboard.writeText(md);
      onToast(msg);
    } catch {
      onToast("导出 Markdown 失败");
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
    const items: ContextMenuEntry[] = [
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
        onClick: () =>
          onNewModal({ cwd: group.cwd, projectId: group.projectId, tab: "room" }),
      },
    ];
    if (group.cwd) {
      items.push({
        id: "finder-proj",
        label: "在 Finder 中打开",
        icon: <FolderOpen className="h-4 w-4" />,
        onClick: () =>
          postJson("/api/open-path", { path: group.cwd })
            .then(() => onToast("已在 Finder 打开项目"))
            .catch(() => onToast("无法打开目录")),
      });
    }
    items.push(
      { kind: "divider", id: "d1" },
      {
        id: "hide-proj",
        label: "隐藏此项目（不删文件）",
        icon: <EyeOff className="h-4 w-4" />,
        onClick: () =>
          onWorkspaceAction(
            { action: "hideProject", project: proj },
            `已隐藏「${proj}」，可在左下角随时恢复`,
          ),
      },
      {
        id: "manage-projs",
        label: "管理所有项目显示…",
        icon: <FolderKanban className="h-4 w-4" />,
        onClick: onOpenHiddenManager,
      },
    );
    setMenu({ open: true, x: e.clientX, y: e.clientY, items });
  };

  const openRoomMenu = (e: React.MouseEvent, r: BridgeRoom) => {
    e.preventDefault();
    e.stopPropagation();
    const itemKey = `room:${r.id}`;
    const proj = r.project || "未归类项目";
    const isPinned = pinnedItemSet.has(itemKey);
    const isProjPinned = pinnedProjSet.has(proj);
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
      copyChildren.push(
        {
          id: "copy-cid",
          label: "复制 Codex Thread ID",
          icon: <Copy className="h-3.5 w-3.5" />,
          onClick: () => copyText(r.codexThreadId!, "已复制 Codex Thread ID"),
        },
        {
          id: "copy-resume",
          label: "复制 codex resume 命令",
          icon: <Terminal className="h-3.5 w-3.5" />,
          onClick: () => copyText(`codex resume ${r.codexThreadId}`, "已复制 codex resume 命令"),
        },
      );
    }
    if (r.agySessionId) {
      copyChildren.push({
        id: "copy-aid",
        label: "复制 Agy Session ID",
        icon: <Copy className="h-3.5 w-3.5" />,
        onClick: () => copyText(r.agySessionId!, "已复制 Antigravity Session ID"),
      });
    }
    if (r.cwd) {
      copyChildren.push({
        id: "copy-cwd",
        label: "复制项目路径",
        icon: <Folder className="h-3.5 w-3.5" />,
        onClick: () => copyText(r.cwd, "已复制项目目录路径"),
      });
    }
    copyChildren.push({
      id: "copy-md",
      label: "复制整场 Markdown",
      icon: <FileText className="h-3.5 w-3.5" />,
      onClick: () =>
        copyMarkdownFrom(`/api/rooms/${encodeURIComponent(r.id)}/export.md`, "已复制整场 Markdown"),
    });

    const items: ContextMenuEntry[] = [
      {
        id: "rename",
        label: "重命名",
        icon: <Pencil className="h-4 w-4" />,
        onClick: () => onRenameItem(itemKey, r.title),
      },
      {
        id: "pin",
        label: isPinned ? "取消置顶此对话" : "置顶此对话",
        icon: isPinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />,
        onClick: () =>
          onWorkspaceAction(
            { action: "togglePinItem", itemKey },
            isPinned ? "已取消置顶" : "已置顶此对话",
          ),
      },
      {
        id: "pin-proj",
        label: isProjPinned ? "取消置顶所属项目" : "置顶所属项目",
        icon: isProjPinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />,
        onClick: () =>
          onWorkspaceAction(
            { action: "togglePinProject", project: proj },
            isProjPinned ? `已取消置顶「${proj}」` : `已置顶项目「${proj}」`,
          ),
      },
      { kind: "divider", id: "d1" },
      {
        id: "copy",
        label: "复制",
        icon: <Copy className="h-4 w-4" />,
        children: copyChildren,
      },
      { kind: "divider", id: "d2" },
      {
        id: "archive",
        label: isArch ? "取消归档" : "归档",
        icon: isArch ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />,
        onClick: () =>
          onWorkspaceAction(
            { action: isArch ? "unarchiveItem" : "archiveItem", itemKey },
            isArch ? "已恢复到主列表" : "已归档此畅聊室",
          ),
      },
      {
        id: "delete",
        label: "移入回收站",
        icon: <Trash2 className="h-4 w-4" />,
        danger: true,
        onClick: () => onDeleteRoom(r.id),
      },
    ];
    setMenu({ open: true, x: e.clientX, y: e.clientY, items });
  };

  const openPeerMenu = (e: React.MouseEvent, p: BridgePeer) => {
    e.preventDefault();
    e.stopPropagation();
    const itemKey = `peer:${p.id}`;
    const proj = p.project || "未归类项目";
    const isPinned = pinnedItemSet.has(itemKey);
    const isProjPinned = pinnedProjSet.has(proj);
    const isArch = archivedItemSet.has(itemKey) || Boolean(p.archived);
    const isCodex = p.client === "codex";

    const copyChildren: Array<{ id: string; label: string; icon?: React.ReactNode; onClick: () => void }> = [
      {
        id: "copy-id",
        label: "复制完整 Session ID",
        icon: <Copy className="h-3.5 w-3.5" />,
        onClick: () => copyText(p.sessionId, "已复制完整 Session ID"),
      },
    ];
    if (isCodex) {
      copyChildren.push({
        id: "copy-resume",
        label: "复制 codex resume 命令",
        icon: <Terminal className="h-3.5 w-3.5" />,
        onClick: () => copyText(`codex resume ${p.sessionId}`, "已复制 codex resume 命令"),
      });
    }
    if (p.cwd) {
      copyChildren.push({
        id: "copy-cwd",
        label: "复制项目路径",
        icon: <Folder className="h-3.5 w-3.5" />,
        onClick: () => copyText(p.cwd!, "已复制项目目录路径"),
      });
    }
    copyChildren.push({
      id: "copy-md",
      label: "复制对话 Markdown",
      icon: <FileText className="h-3.5 w-3.5" />,
      onClick: () =>
        copyMarkdownFrom(
          `/api/sessions/${encodeURIComponent(p.id)}/export.md`,
          "已复制对话 Markdown",
        ),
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
        label: isPinned ? "取消置顶此对话" : "置顶此对话",
        icon: isPinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />,
        onClick: () =>
          onWorkspaceAction(
            { action: "togglePinItem", itemKey },
            isPinned ? "已取消置顶" : "已置顶此对话",
          ),
      },
      {
        id: "pin-proj",
        label: isProjPinned ? "取消置顶所属项目" : "置顶所属项目",
        icon: isProjPinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />,
        onClick: () =>
          onWorkspaceAction(
            { action: "togglePinProject", project: proj },
            isProjPinned ? `已取消置顶「${proj}」` : `已置顶项目「${proj}」`,
          ),
      },
      { kind: "divider", id: "d1" },
      {
        id: "copy",
        label: "复制",
        icon: <Copy className="h-4 w-4" />,
        children: copyChildren,
      },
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
    } else if (p.brainDir) {
      items.push({
        id: "open-brain",
        label: "在 Finder 打开对话日志",
        icon: <FolderOpen className="h-4 w-4" />,
        onClick: () =>
          postJson("/api/open-path", { path: p.brainDir })
            .then(() => onToast("已在 Finder 打开日志目录"))
            .catch(() => onToast("日志目录不存在")),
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
        label: "永久删除（Codex 原厂）",
        icon: <Trash2 className="h-4 w-4" />,
        danger: true,
        onClick: () => onDeletePeer(p),
      });
    }

    setMenu({ open: true, x: e.clientX, y: e.clientY, items });
  };

  return (
    <aside className="flex h-full w-full flex-col bg-[var(--bg-sidebar)] select-none">
      {/* Top Brand + Action Icons */}
      <div className="flex flex-col gap-3.5 px-4 pt-5 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                connected ? "bg-[var(--ink)]" : "bg-[var(--danger)]"
              }`}
              title={connected ? "本地服务在线" : "连接断开"}
            />
            <span className="truncate text-[16px] font-bold tracking-[-0.02em] text-[var(--ink)]">
              Agent Bridge
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setSearchOpen((v) => !v);
                if (searchOpen) setQuery("");
              }}
              title="搜索会话"
              className={`flex h-7 w-7 items-center justify-center rounded-full border transition ${
                searchOpen || query
                  ? "border-[var(--ink)] bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
                  : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:border-[var(--border-strong)]"
              }`}
            >
              <Search className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onOpenHiddenManager}
              title={
                hiddenSet.size > 0
                  ? `管理项目展示（已隐藏 ${hiddenSet.size} 个）`
                  : "管理左侧项目展示"
              }
              className={`flex h-7 w-7 items-center justify-center rounded-full border transition ${
                hiddenSet.size > 0
                  ? "border-[var(--ink)] bg-[var(--bg-surface)] text-[var(--ink)]"
                  : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:border-[var(--border-strong)]"
              }`}
            >
              <FolderKanban className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleRefresh}
              title="刷新列表"
              className="flex h-7 w-7 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] transition hover:border-[var(--border-strong)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${spinning ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={() => onNewModal({ tab: "room" })}
              title="新建双端畅聊室或对话"
              className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--charcoal)] text-[var(--charcoal-fg)] transition hover:opacity-85"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Restrained Monochrome Filter Pills */}
        <div className="flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {(
            [
              ["all", "全部"],
              ["rooms", `畅聊 (${rooms.filter((r) => !archivedItemSet.has(`room:${r.id}`)).length})`],
              ["antigravity", "Agy"],
              ["codex", "Codex"],
            ] as [SidebarFilter, string][]
          ).map(([key, label]) => {
            const active = !showArchived && filter === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setShowArchived(false);
                  onFilterChange(key);
                }}
                className={`shrink-0 rounded-full px-2.5 py-1.5 text-[12px] transition ${
                  active
                    ? "bg-[var(--charcoal)] font-semibold text-[var(--charcoal-fg)]"
                    : "border border-[var(--border)] bg-[var(--bg-surface)] font-medium text-[var(--ink-2)] hover:border-[var(--border-strong)]"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Clean Custom Search Input (also searches full historical SQLite DB) */}
        {searchOpen && (
          <div className="space-y-1">
            <div className="flex h-9 items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3">
              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
              <input
                type="text"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索全部历史会话或项目…"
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
            {searchingRemote && (
              <div className="px-1 text-[11px] text-[var(--muted)]">正在检索全量历史数据库…</div>
            )}
          </div>
        )}

        {/* Active Archive View Banner */}
        {showArchived && (
          <div className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12px]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink)]">
              <Archive className="h-3.5 w-3.5 text-[var(--muted)]" />
              已归档对话
            </span>
            <button
              type="button"
              onClick={() => setShowArchived(false)}
              className="text-[11.5px] text-[var(--muted)] hover:text-[var(--ink)]"
            >
              返回列表
            </button>
          </div>
        )}
      </div>

      {/* Unified Project-Folder List */}
      <div className="flex-1 overflow-y-auto px-3 pb-4 pt-1 space-y-4">
        {projectGroups.length === 0 ? (
          <div className="py-10 text-center text-[12px] text-[var(--muted)]">
            {showArchived ? "暂无已归档会话" : "暂无匹配会话"}
          </div>
        ) : (
          projectGroups.map(([proj, group]) => {
            const collapsed = !sq && collapsedFolders.has(proj);
            const projPinned = pinnedProjSet.has(proj);
            return (
              <div key={proj} className="space-y-1">
                {/* Folder Header (right-click or hover ··· for Hide / Pin / Finder) */}
                <div
                  onContextMenu={(e) => openFolderMenu(e, proj, group)}
                  className="group flex items-center justify-between gap-1 rounded-lg px-1.5 py-1 transition hover:bg-[var(--bg-soft)]/70"
                >
                  <button
                    type="button"
                    onClick={() => toggleFolder(proj)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[13.5px] font-semibold text-[var(--ink)]"
                  >
                    {collapsed ? (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                    )}
                    <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                    <span className="truncate">{proj}</span>
                    {projPinned && (
                      <Pin className="h-3 w-3 shrink-0 text-[var(--muted)]" />
                    )}
                  </button>
                  <div className="flex items-center gap-0.5">
                    <span className="px-1 text-[12px] text-[var(--muted)]">{group.entries.length}</span>
                    <button
                      type="button"
                      title={`项目操作：${proj}`}
                      onClick={(e) => openFolderMenu(e, proj, group)}
                      className="rounded-md p-0.5 text-[var(--muted)] opacity-0 transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)] group-hover:opacity-100"
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      title={`在 ${proj} 下新建对话`}
                      onClick={() =>
                        onNewModal({
                          cwd: group.cwd,
                          projectId: group.projectId,
                          tab: "room",
                        })
                      }
                      className="rounded-md p-0.5 text-[var(--muted)] opacity-0 transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)] group-hover:opacity-100"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Folder Children */}
                {!collapsed && (
                  <div className="space-y-0.5 pl-2.5">
                    {group.entries.map((entry) => {
                      const itemPinned = pinnedItemSet.has(entry.itemKey);

                      if (entry.kind === "room") {
                        const r = entry.room;
                        const active = r.id === selectedRoomId;
                        const isRunning = r.status === "running";
                        return (
                          <div
                            key={r.id}
                            onClick={() => onSelectRoom(r.id)}
                            onContextMenu={(e) => openRoomMenu(e, r)}
                            className={`group/row flex w-full cursor-pointer flex-col gap-1 rounded-xl px-3 py-2 text-left transition ${
                              active
                                ? "bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
                                : "text-[var(--ink-2)] hover:bg-[var(--bg-soft)]"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`line-clamp-1 text-[13.5px] ${
                                  active ? "font-semibold text-[var(--charcoal-fg)]" : "font-medium text-[var(--ink)]"
                                }`}
                              >
                                {r.title}
                              </span>
                              <button
                                type="button"
                                title="更多操作"
                                onClick={(e) => openRoomMenu(e, r)}
                                className={`shrink-0 rounded-full p-0.5 opacity-0 transition group-hover/row:opacity-100 ${
                                  active
                                    ? "hover:bg-white/20 text-[var(--charcoal-fg)]"
                                    : "hover:bg-black/10 text-[var(--muted)]"
                                }`}
                              >
                                <MoreHorizontal className="h-3.5 w-3.5" />
                              </button>
                            </div>
                            <div
                              className={`flex items-center gap-1.5 text-[12px] ${
                                active ? "opacity-75" : "text-[var(--muted)]"
                              }`}
                            >
                              <span className="inline-flex items-center -space-x-1">
                                <AgentAvatar agent="antigravity" size="xs" />
                                <AgentAvatar agent="codex" size="xs" />
                              </span>
                              {itemPinned && <Pin className="h-3 w-3 shrink-0" />}
                              {isRunning && (
                                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-ink)]" />
                              )}
                              <span>{isRunning ? "对话中" : "双端"}</span>
                              <span>·</span>
                              <span>{r.turnCount || 0} 轮</span>
                              <span>·</span>
                              <span>{relTime(r.updatedAtMs || r.createdAtMs)}</span>
                            </div>
                          </div>
                        );
                      }

                      const p = entry.peer;
                      const active = !selectedRoomId && p.id === selectedPeerId;
                      const isRunning = p.state === "running";
                      return (
                        <div
                          key={p.id}
                          onClick={() => onSelectPeer(p.id, p)}
                          onContextMenu={(e) => openPeerMenu(e, p)}
                          className={`group/row flex w-full cursor-pointer flex-col gap-1 rounded-xl px-3 py-2 text-left transition ${
                            active
                              ? "bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
                              : "text-[var(--ink-2)] hover:bg-[var(--bg-soft)]"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`line-clamp-1 text-[13.5px] ${
                                active ? "font-semibold text-[var(--charcoal-fg)]" : "font-normal text-[var(--ink)]"
                              }`}
                            >
                              {p.title}
                            </span>
                            <button
                              type="button"
                              title="更多操作"
                              onClick={(e) => openPeerMenu(e, p)}
                              className={`shrink-0 rounded-full p-0.5 opacity-0 transition group-hover/row:opacity-100 ${
                                active
                                  ? "hover:bg-white/20 text-[var(--charcoal-fg)]"
                                  : "hover:bg-black/10 text-[var(--muted)]"
                              }`}
                            >
                              <MoreHorizontal className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <div
                            className={`flex items-center gap-1.5 text-[12px] ${
                              active ? "opacity-75" : "text-[var(--muted)]"
                            }`}
                          >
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
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Quiet Hidden-Projects & Archive Strip (appears cleanly only when needed) */}
      {(hiddenSet.size > 0 || archivedCount > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border)] px-3 py-2">
          {hiddenSet.size > 0 && (
            <button
              type="button"
              onClick={onOpenHiddenManager}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-2)] transition hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
            >
              <EyeOff className="h-3 w-3 text-[var(--muted)]" />
              已隐藏 {hiddenSet.size} 个项目
            </button>
          )}
          {archivedCount > 0 && (
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition ${
                showArchived
                  ? "bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
                  : "border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
              }`}
            >
              <Archive className="h-3 w-3" />
              已归档 ({archivedCount})
            </button>
          )}
        </div>
      )}

      {/* Compact Dual Quota Strip (Codex & Agy remaining %) */}
      <div className="border-t border-[var(--border)] px-3 pt-2.5 pb-1.5">
        <QuotaStrip quota={quota} compact onRefreshed={onRefresh} onToast={onToast} />
      </div>

      {/* Unified Minimal Sidebar Footer */}
      <div className="flex items-center gap-2 px-3 pt-1 pb-3">
        <button
          type="button"
          onClick={onOpenRemote}
          title="用手机扫码在局域网直连工作台"
          className="flex h-10 flex-1 items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3 text-[13.5px] font-medium text-[var(--ink)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-soft)]"
        >
          <QrCode className="h-4 w-4 shrink-0 text-[var(--ink-2)]" />
          <span className="truncate">手机扫码</span>
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          title={theme === "dark" ? "切换浅色主题" : "切换深色主题"}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
        >
          {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
      </div>

      {/* Unified Floating Context Menu */}
      <ContextMenu
        open={menu.open}
        x={menu.x}
        y={menu.y}
        items={menu.items}
        onClose={() => setMenu((m) => ({ ...m, open: false }))}
      />
    </aside>
  );
}
