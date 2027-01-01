"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, GitBranch, MessageSquarePlus, MoreHorizontal, PanelLeft, X } from "lucide-react";
import type {
  BridgePeer,
  BridgeState,
  CenterView,
  QuoteItem,
  RoomMessage,
  RoomTarget,
  SidebarFilter,
  TranscriptTurn,
  WorkspacePrefs,
} from "@/lib/types";
import {
  deleteJson,
  fetchRoomMessages,
  fetchState,
  fetchTranscript,
  postJson,
  stopNativeSession,
  updateRoomIdentitiesApi,
} from "@/lib/api";
import { ActivityRail, type AppViewMode } from "./ActivityRail";
import { Sidebar } from "./Sidebar";
import { StudioView } from "./StudioView";
import { MessageStream } from "./MessageStream";
import { Composer } from "./Composer";
import { MoreDrawer } from "./MorePopover";
import { SettingsModal } from "./SettingsModal";
import { MobileHome } from "./MobileHome";
import { NewSessionModal, RemoteQrModal } from "./Modals";
import { HiddenProjectsModal } from "./HiddenProjectsModal";
import { SideThreadPanel } from "./SideThreadPanel";
import { GitDiffPanel } from "./GitDiffPanel";
import { FilePreviewModal } from "./FilePreviewModal";
import { FreshHandoffModal, PinnedRulesModal, RoomAuditModal } from "./RoomToolsModals";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { PromptDialog } from "./ui/PromptDialog";
import { Toast } from "./ui/Toast";

const EMPTY_WORKSPACE_PREFS: WorkspacePrefs = {
  hiddenProjects: [],
  pinnedProjects: [],
  pinnedItems: [],
  archivedItems: [],
  customTitles: {},
};

export function Workbench() {
  const [state, setState] = useState<BridgeState | null>(null);
  const [connected, setConnected] = useState(false);

  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(null);
  const [mobileScreen, setMobileScreen] = useState<"home" | "detail">("home");

  const [filter, setFilter] = useState<SidebarFilter>("all");
  const [centerView, setCenterView] = useState<CenterView>("chat");
  const [roomTarget, setRoomTarget] = useState<RoomTarget>("both");
  const [roomTargetsMap, setRoomTargetsMap] = useState<Record<string, RoomTarget>>({});
  const [peerConfigsMap, setPeerConfigsMap] = useState<
    Record<string, { model?: string; effort?: string; mode?: string }>
  >({});

  const [appViewMode, setAppViewMode] = useState<AppViewMode>("chat");
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(268);
  const [sideWidth, setSideWidth] = useState(380);
  const [draggingEdge, setDraggingEdge] = useState<"left" | "right" | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [roomToolModal, setRoomToolModal] = useState<"rules" | "audit" | "fresh" | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [newModal, setNewModal] = useState<{
    open: boolean;
    tab?: "room" | "codex" | "antigravity";
    cwd?: string;
    projectId?: string;
  }>({ open: false });

  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [uiStyle, setUiStyle] = useState<"bridge" | "codex">("bridge");
  const [fontSize, setFontSize] = useState(14.5);
  const [mdPreview, setMdPreview] = useState(true);
  const [zoomSrc, setZoomSrc] = useState<string | null>(null);
  const [previewFilePath, setPreviewFilePath] = useState<string | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  useEffect(() => {
    const onPreview = (ev: Event) => {
      const p = (ev as CustomEvent<{ path?: string }>).detail?.path;
      if (p) setPreviewFilePath(p);
    };
    window.addEventListener("agent-bridge:preview-file", onPreview);
    return () => window.removeEventListener("agent-bridge:preview-file", onPreview);
  }, []);
  const [pendingDeletePeer, setPendingDeletePeer] = useState<BridgePeer | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ itemKey: string; title: string } | null>(null);
  const [hiddenModalOpen, setHiddenModalOpen] = useState(false);
  const [composerQuotes, setComposerQuotes] = useState<QuoteItem[]>([]);
  const [composerExternalDraft, setComposerExternalDraft] = useState<{
    id: number;
    text: string;
  } | null>(null);
  const [sideOpen, setSideOpen] = useState(false);
  const [gitDiffOpen, setGitDiffOpen] = useState(false);
  const [gitChangeCount, setGitChangeCount] = useState(0);
  const [activeSideThreadId, setActiveSideThreadId] = useState<string | null>(null);
  const [sideDraftQuote, setSideDraftQuote] = useState<QuoteItem | null>(null);
  const [sideDraftAgent, setSideDraftAgent] = useState<"antigravity" | "codex">("antigravity");
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 2000);
  }, []);

  const [turns, setTurns] = useState<TranscriptTurn[]>([]);
  const [turnLimit, setTurnLimit] = useState(40);
  const [loadAllTurns, setLoadAllTurns] = useState(false);
  const [transcriptMeta, setTranscriptMeta] = useState<{ total: number; hasMore: boolean }>({
    total: 0,
    hasMore: false,
  });
  const [loadingMoreHistory, setLoadingMoreHistory] = useState(false);
  const [selectedExtraPeer, setSelectedExtraPeer] = useState<BridgePeer | null>(null);
  const [fullRoomMessages, setFullRoomMessages] = useState<{
    roomId: string;
    messages: RoomMessage[];
  } | null>(null);
  const initSelectionDone = useRef(false);

  // Hydrate persisted user preferences
  useEffect(() => {
    try {
      const t = localStorage.getItem("agent-bridge:theme");
      if (t === "dark" || t === "light") {
        setTheme(t);
        document.documentElement.setAttribute("data-theme", t);
      }
      const us = localStorage.getItem("agent-bridge:uiStyle");
      if (us === "codex" || us === "bridge") {
        setUiStyle(us);
        document.documentElement.setAttribute("data-ui-style", us);
      }
      const fs = parseFloat(localStorage.getItem("agent-bridge:fontSize") || "");
      if (fs >= 12 && fs <= 20) {
        setFontSize(fs);
        document.documentElement.style.setProperty("--chat-font", `${fs}px`);
      }
      const md = localStorage.getItem("agent-bridge:mdPreview");
      if (md === "0") setMdPreview(false);
      const sw = parseInt(localStorage.getItem("agent-bridge:sidebarWidth") || "", 10);
      if (sw >= 220 && sw <= 480) setSidebarWidth(sw);
      const rw = parseInt(localStorage.getItem("agent-bridge:sideWidth") || "", 10);
      if (rw >= 280 && rw <= 780) setSideWidth(rw);
      const rtRaw = localStorage.getItem("agent-bridge:roomTargets");
      if (rtRaw) {
        const parsed = JSON.parse(rtRaw);
        if (parsed && typeof parsed === "object") setRoomTargetsMap(parsed);
      }
      const pcRaw = localStorage.getItem("agent-bridge:peerConfigs");
      if (pcRaw) {
        const parsed = JSON.parse(pcRaw);
        if (parsed && typeof parsed === "object") setPeerConfigsMap(parsed);
      }
    } catch {}
  }, []);

  // Sync default speaker whenever active room changes (smoothly migrate legacy "both"/"mention" values)
  useEffect(() => {
    if (!selectedRoomId) return;
    const saved = roomTargetsMap[selectedRoomId];
    if (saved === "antigravity" || saved === "codex") {
      setRoomTarget(saved);
    } else {
      const r = (state?.rooms || []).find((x) => x.id === selectedRoomId);
      setRoomTarget(r?.firstSpeaker === "codex" ? "codex" : "antigravity");
    }
  }, [selectedRoomId, roomTargetsMap, state?.rooms]);

  const handleRoomTargetChange = useCallback(
    (next: RoomTarget) => {
      setRoomTarget(next);
      if (!selectedRoomId) return;
      setRoomTargetsMap((prev) => {
        const updated = { ...prev, [selectedRoomId]: next };
        try {
          localStorage.setItem("agent-bridge:roomTargets", JSON.stringify(updated));
        } catch {}
        return updated;
      });
    },
    [selectedRoomId],
  );

  const handleUpdatePeerConfig = useCallback(
    (peerId: string, patch: { model?: string; effort?: string; mode?: string }) => {
      setPeerConfigsMap((prev) => {
        const next = { ...prev, [peerId]: { ...(prev[peerId] || {}), ...patch } };
        try {
          localStorage.setItem("agent-bridge:peerConfigs", JSON.stringify(next));
        } catch {}
        return next;
      });
      showToast("已保存本会话的模型与档位");
    },
    [showToast],
  );

  // Drag-to-resize handler for both Left Sidebar and Right SideThreadPanel
  const startResize = useCallback(
    (edge: "left" | "right", startClientX: number) => {
      const startW = edge === "left" ? sidebarWidth : sideWidth;
      setDraggingEdge(edge);
      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      let latest = startW;
      const onMove = (ev: MouseEvent) => {
        const dx = ev.clientX - startClientX;
        if (edge === "left") {
          latest = Math.max(220, Math.min(480, Math.round(startW + dx)));
          setSidebarWidth(latest);
        } else {
          const maxRight = Math.min(780, Math.max(420, Math.round(window.innerWidth * 0.65)));
          latest = Math.max(280, Math.min(maxRight, Math.round(startW - dx)));
          setSideWidth(latest);
        }
      };
      const onUp = () => {
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
        setDraggingEdge(null);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        try {
          localStorage.setItem(
            edge === "left" ? "agent-bridge:sidebarWidth" : "agent-bridge:sideWidth",
            String(latest),
          );
        } catch {}
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [sidebarWidth, sideWidth],
  );

  const setAppTheme = (next: "light" | "dark") => {
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("agent-bridge:theme", next);
    } catch {}
  };

  const setAppUiStyle = (next: "bridge" | "codex") => {
    setUiStyle(next);
    document.documentElement.setAttribute("data-ui-style", next);
    try {
      localStorage.setItem("agent-bridge:uiStyle", next);
    } catch {}
    showToast(
      next === "codex"
        ? "已切换为 Codex 原厂视觉风格（无框平铺流 + 紧凑侧边栏）"
        : "已切回默认卡片视觉风格",
    );
  };

  const changeFontSize = (next: number) => {
    const clamped = Math.max(12, Math.min(20, Math.round(next * 10) / 10));
    setFontSize(clamped);
    document.documentElement.style.setProperty("--chat-font", `${clamped}px`);
    try {
      localStorage.setItem("agent-bridge:fontSize", String(clamped));
    } catch {}
  };

  const toggleMdPreview = () => {
    setMdPreview((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("agent-bridge:mdPreview", next ? "1" : "0");
      } catch {}
      return next;
    });
  };

  const applyIncomingState = useCallback((next: BridgeState) => {
    setState(next);
    setConnected(true);
    if (!initSelectionDone.current) {
      initSelectionDone.current = true;
      let restored = false;
      try {
        const raw = localStorage.getItem("agent-bridge:lastSelection");
        if (raw) {
          const parsed = JSON.parse(raw) as { type?: string; id?: string };
          if (parsed?.type === "room" && parsed.id && (next.rooms || []).some((r) => r.id === parsed.id)) {
            setSelectedRoomId(parsed.id);
            setSelectedPeerId(null);
            restored = true;
          } else if (parsed?.type === "peer" && parsed.id && (next.peers || []).some((p) => p.id === parsed.id)) {
            setSelectedRoomId(null);
            setSelectedPeerId(parsed.id);
            restored = true;
          }
        }
      } catch {}
      if (!restored) {
        if ((next.rooms || []).length > 0) {
          setSelectedRoomId(next.rooms[0].id);
        } else if ((next.peers || []).length > 0) {
          setSelectedPeerId(next.peers[0].id);
        }
      }
    }
  }, []);

  const refreshNow = useCallback(async () => {
    try {
      const data = await fetchState();
      applyIncomingState(data);
    } catch {
      setConnected(false);
    }
  }, [applyIncomingState]);

  // Initial fetch + SSE live stream
  useEffect(() => {
    refreshNow();
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      es = new EventSource("/api/events");
      const handleEvent = (ev: MessageEvent) => {
        try {
          const payload = JSON.parse(ev.data);
          if (payload && (payload.peers || payload.rooms)) {
            applyIncomingState(payload);
          }
        } catch {}
      };
      // Server sends named `event: state` frames; bind both named & default listeners!
      es.addEventListener("state", handleEvent);
      es.onmessage = handleEvent;
      es.onerror = () => {
        setConnected(false);
        es?.close();
        retryTimer = setTimeout(connect, 2500);
      };
    };
    connect();

    return () => {
      es?.close();
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [refreshNow, applyIncomingState]);

  // Keep selection valid if a room is deleted
  useEffect(() => {
    if (!state) return;
    if (selectedRoomId && !state.rooms.some((r) => r.id === selectedRoomId)) {
      setSelectedRoomId(state.rooms[0]?.id || null);
      if (!state.rooms[0] && state.peers[0]) setSelectedPeerId(state.peers[0].id);
    }
  }, [state, selectedRoomId]);

  const activePeerState = useMemo(
    () => state?.peers.find((p) => p.id === selectedPeerId)?.state || "",
    [state?.peers, selectedPeerId],
  );
  const hasStreamingTurn = turns.some((t) => t.streaming);

  // Load transcript when viewing a native peer (fast 1.2s polling while actively thinking/running, 4s when idle)
  useEffect(() => {
    if (selectedRoomId || !selectedPeerId) {
      setTurns([]);
      setTranscriptMeta({ total: 0, hasMore: false });
      return;
    }
    let alive = true;
    const load = async () => {
      const res = await fetchTranscript(selectedPeerId, turnLimit, loadAllTurns);
      if (alive) {
        setTurns(res.turns);
        setTranscriptMeta({ total: res.total, hasMore: res.hasMore });
        setLoadingMoreHistory(false);
      }
    };
    load();
    const isAgyPeer = selectedPeerId.startsWith("antigravity:");
    const intervalMs =
      activePeerState === "running" || hasStreamingTurn
        ? isAgyPeer
          ? 500
          : 1200
        : 4000;
    const timer = setInterval(load, intervalMs);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [selectedRoomId, selectedPeerId, turnLimit, loadAllTurns, activePeerState, hasStreamingTurn]);

  const rawActiveRoom = useMemo(
    () => (selectedRoomId && state ? state.rooms.find((r) => r.id === selectedRoomId) || null : null),
    [selectedRoomId, state],
  );
  // If user clicked "加载更早记录" on a >80-message Live Room, merge full history with latest live messages
  const activeRoom = useMemo(() => {
    if (!rawActiveRoom) return null;
    if (!fullRoomMessages || fullRoomMessages.roomId !== rawActiveRoom.id) return rawActiveRoom;
    const byId = new Map<string, RoomMessage>();
    for (const m of fullRoomMessages.messages) byId.set(m.id, m);
    for (const m of rawActiveRoom.messages) byId.set(m.id, m);
    return {
      ...rawActiveRoom,
      messages: Array.from(byId.values()),
      truncated: 0,
    };
  }, [rawActiveRoom, fullRoomMessages]);

  const activePeer = useMemo(() => {
    if (activeRoom || !selectedPeerId) return null;
    const fromState = state?.peers.find((p) => p.id === selectedPeerId) || null;
    if (fromState) return fromState;
    if (selectedExtraPeer && selectedExtraPeer.id === selectedPeerId) return selectedExtraPeer;
    return null;
  }, [activeRoom, selectedPeerId, state, selectedExtraPeer]);

  const selectRoom = (id: string) => {
    setSelectedRoomId(id);
    setSelectedPeerId(null);
    setSelectedExtraPeer(null);
    setFullRoomMessages(null);
    setCenterView("chat");
    setMobileScreen("detail");
    setComposerQuotes([]);
    setSideDraftQuote(null);
    setActiveSideThreadId(null);
    try {
      localStorage.setItem("agent-bridge:lastSelection", JSON.stringify({ type: "room", id }));
    } catch {}
  };

  const selectPeer = (id: string, peerObj?: BridgePeer) => {
    setSelectedRoomId(null);
    setSelectedPeerId(id);
    setSelectedExtraPeer(peerObj || null);
    setTurnLimit(40);
    setLoadAllTurns(false);
    setFullRoomMessages(null);
    setCenterView("chat");
    setMobileScreen("detail");
    setComposerQuotes([]);
    setSideDraftQuote(null);
    setActiveSideThreadId(null);
    try {
      localStorage.setItem("agent-bridge:lastSelection", JSON.stringify({ type: "peer", id }));
    } catch {}
  };

  const hasMoreHistory = activeRoom
    ? Boolean(activeRoom.truncated && activeRoom.truncated > 0)
    : activePeer
      ? transcriptMeta.hasMore
      : false;
  const remainingHistoryCount = activeRoom
    ? activeRoom.truncated || 0
    : Math.max(0, transcriptMeta.total - turns.length);

  const handleLoadMoreHistory = async () => {
    if (loadingMoreHistory) return;
    if (activeRoom) {
      setLoadingMoreHistory(true);
      try {
        const res = await fetchRoomMessages(activeRoom.id, true);
        setFullRoomMessages({ roomId: activeRoom.id, messages: res.messages });
      } finally {
        setLoadingMoreHistory(false);
      }
      return;
    }
    if (activePeer) {
      setLoadingMoreHistory(true);
      if (remainingHistoryCount <= 120) {
        setLoadAllTurns(true);
      } else {
        setTurnLimit((prev) => prev + 80);
      }
    }
  };

  const currentParentKey = activeRoom
    ? `room:${activeRoom.id}`
    : activePeer
      ? `peer:${activePeer.id}`
      : "";
  const currentParentTitle = activeRoom ? activeRoom.title : activePeer ? activePeer.title : "";
  const currentParentCwd = activeRoom ? activeRoom.cwd : activePeer?.cwd || "";

  const currentSideThreads = useMemo(
    () => (state?.sideThreads || []).filter((t) => t.parentKey === currentParentKey),
    [state?.sideThreads, currentParentKey],
  );

  // Keep side thread selection valid when switching conversations or deleting
  useEffect(() => {
    if (activeSideThreadId && !currentSideThreads.some((t) => t.id === activeSideThreadId)) {
      setActiveSideThreadId(null);
    }
  }, [activeSideThreadId, currentSideThreads]);

  const handleAddQuote = useCallback(
    (quote: QuoteItem) => {
      setComposerQuotes((prev) => [...prev.slice(-5), quote]);
      showToast("已添加到引用");
    },
    [showToast],
  );

  const handleOpenSideAsk = useCallback(
    (quote: QuoteItem) => {
      setSideDraftQuote(quote);
      setActiveSideThreadId(null);
      if (quote.sender === "codex" || quote.sender === "antigravity") {
        setSideDraftAgent(quote.sender);
      } else if (activePeer?.client === "codex" || activePeer?.client === "antigravity") {
        setSideDraftAgent(activePeer.client);
      }
      setGitDiffOpen(false);
      setSideOpen(true);
    },
    [activePeer?.client],
  );

  const handleToggleSidePanel = () => {
    if (sideOpen) {
      setSideOpen(false);
      return;
    }
    setGitDiffOpen(false);
    if (!activeSideThreadId && !sideDraftQuote && currentSideThreads.length > 0) {
      setActiveSideThreadId(currentSideThreads[0].id);
    }
    setSideOpen(true);
  };

  const handleToggleGitDiff = () => {
    setGitDiffOpen((prev) => {
      const next = !prev;
      if (next) setSideOpen(false);
      return next;
    });
  };

  const handleDeleteRoom = (id: string) => {
    setPendingDeleteId(id);
  };

  const confirmDeleteRoom = async () => {
    if (!pendingDeleteId) return;
    const id = pendingDeleteId;
    setPendingDeleteId(null);
    await deleteJson(`/api/rooms/${encodeURIComponent(id)}`);
    if (selectedRoomId === id) {
      setSelectedRoomId(null);
      setMobileScreen("home");
    }
    showToast("已移入 .trash 回收站");
    refreshNow();
  };

  const confirmDeletePeer = async () => {
    if (!pendingDeletePeer) return;
    const p = pendingDeletePeer;
    setPendingDeletePeer(null);
    try {
      await postJson(`/api/sessions/${encodeURIComponent(p.id)}/delete`, {});
      if (selectedPeerId === p.id) {
        setSelectedPeerId(null);
        setSelectedExtraPeer(null);
        setMobileScreen("home");
      }
      showToast("已从 Codex 原厂永久删除");
      refreshNow();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "删除失败");
    }
  };

  const handleWorkspaceAction = useCallback(
    async (payload: Record<string, unknown>, fallbackToast?: string) => {
      try {
        const res = await postJson<{ nativeNote?: string }>("/api/workspace/prefs", payload);
        await refreshNow();
        const note = res.nativeNote || fallbackToast;
        if (note) showToast(note);
      } catch (e) {
        showToast(e instanceof Error ? e.message : "操作失败");
      }
    },
    [refreshNow, showToast],
  );

  const handleRenameConfirm = async (newTitle: string) => {
    if (!renameTarget) return;
    const { itemKey } = renameTarget;
    setRenameTarget(null);
    await handleWorkspaceAction({ action: "renameItem", itemKey, title: newTitle }, "已更新对话标题");
  };

  const handleSend = async (payload: {
    text: string;
    images: string[];
    mentions: string[];
    quotes: QuoteItem[];
  }) => {
    if (activeRoom) {
      const preferredSpeaker = roomTarget === "codex" ? "codex" : "antigravity";
      await postJson(`/api/rooms/${encodeURIComponent(activeRoom.id)}/message`, {
        text: payload.text,
        target: "mention",
        preferredSpeaker,
        allowAgentMentions: activeRoom.allowAgentMentions !== false,
        images: payload.images,
        mentions: payload.mentions,
        quotes: payload.quotes,
      });
      refreshNow();
      return;
    }
    if (activePeer) {
      const peerCfg = peerConfigsMap[activePeer.id] || {};
      try {
        const res = await postJson<{
          compacted?: boolean;
          message?: string;
          delivery?: { method?: string; reason?: string };
        }>("/api/messages/send", {
          from: "user:workbench",
          to: activePeer.id,
          text: payload.text,
          images: payload.images,
          mentions: payload.mentions,
          quotes: payload.quotes,
          ...(peerCfg.model ? { model: peerCfg.model } : {}),
          ...(peerCfg.effort ? { effort: peerCfg.effort } : {}),
          ...(peerCfg.mode ? { mode: peerCfg.mode } : {}),
          steer: activePeer.client === "antigravity",
          requireReply: false,
          bypassApproval: true,
        });
        if (res?.compacted) {
          showToast(res.message || "上下文已压缩");
        }
        refreshNow();
        if (activePeer.client === "antigravity") {
          setTimeout(() => {
            fetchTranscript(activePeer.id, turnLimit, loadAllTurns)
              .then((t) => {
                setTurns(t.turns);
                setTranscriptMeta({ total: t.total, hasMore: t.hasMore });
              })
              .catch(() => {});
          }, 250);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : "发送失败");
        throw err;
      }
    }
  };

  const handleCompact = async (target?: RoomTarget) => {
    try {
      if (activeRoom) {
        const res = await postJson<{ results?: string[] }>(
          `/api/rooms/${encodeURIComponent(activeRoom.id)}/compact`,
          { target: target || roomTarget },
        );
        refreshNow();
        const summary = res?.results?.join(" · ");
        showToast(summary || "上下文压缩已完成");
        return;
      }
      if (activePeer) {
        const res = await postJson<{ message?: string }>(
          `/api/sessions/${encodeURIComponent(activePeer.id)}/compact`,
          {},
        );
        refreshNow();
        showToast(res?.message || "上下文已压缩");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "压缩上下文失败");
    }
  };

  const rooms = state?.rooms || [];
  const peers = state?.peers || [];
  const modes = state?.modes || [];
  const activeMode = state?.activeMode || { id: "free", name: "自由对话" };
  const workspacePrefs = state?.workspacePrefs || EMPTY_WORKSPACE_PREFS;

  const allProjects = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rooms) {
      const k = r.project || "未归类项目";
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    for (const p of peers) {
      const k = p.project || "未归类项目";
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    for (const hp of workspacePrefs.hiddenProjects || []) {
      if (!counts.has(hp)) counts.set(hp, 0);
    }
    const hiddenSet = new Set(workspacePrefs.hiddenProjects || []);
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count, hidden: hiddenSet.has(name) }))
      .sort((a, b) => {
        if (a.hidden !== b.hidden) return a.hidden ? -1 : 1;
        return b.count - a.count;
      });
  }, [rooms, peers, workspacePrefs.hiddenProjects]);

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--ink)]">
      {/* MOBILE HOME HUB (< 768px when on home screen) */}
      <div className={`w-full md:hidden ${mobileScreen === "home" ? "block" : "hidden"}`}>
        <MobileHome
          rooms={rooms}
          peers={peers}
          workspacePrefs={workspacePrefs}
          quota={state?.quota}
          onRefresh={refreshNow}
          onSelectRoom={selectRoom}
          onSelectPeer={selectPeer}
          onNewModal={(opts) => setNewModal({ open: true, ...opts })}
          onDeleteRoom={handleDeleteRoom}
          onDeletePeer={(p) => setPendingDeletePeer(p)}
          onRenameItem={(itemKey, title) => setRenameTarget({ itemKey, title })}
          onWorkspaceAction={handleWorkspaceAction}
          onOpenHiddenManager={() => setHiddenModalOpen(true)}
          onOpenRemote={() => setRemoteOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onToast={showToast}
        />
      </div>

      {/* FAR-LEFT 52px ACTIVITY RAIL (Desktop: Chat vs Studio + Bottom QR & Settings) */}
      <ActivityRail
        mode={appViewMode}
        connected={connected}
        waitingCount={rooms.filter((r) => r.waitingHuman).length}
        onModeChange={setAppViewMode}
        onOpenRemote={() => setRemoteOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* DESKTOP LEFT SIDEBAR (collapsible + drag-resizable) */}
      {!sidebarHidden && (
        <div
          style={{ width: sidebarWidth }}
          className="relative hidden h-full shrink-0 border-r border-[var(--border)] md:block"
        >
          <Sidebar
            rooms={rooms}
            peers={peers}
            workspacePrefs={workspacePrefs}
            quota={state?.quota}
            connected={connected}
            selectedRoomId={selectedRoomId}
            selectedPeerId={selectedPeerId}
            filter={filter}
            uiStyle={uiStyle}
            onFilterChange={setFilter}
            onSelectRoom={(id) => {
              setAppViewMode("chat");
              selectRoom(id);
            }}
            onSelectPeer={(id, peerObj) => {
              setAppViewMode("chat");
              selectPeer(id, peerObj);
            }}
            onNewModal={(opts) => setNewModal({ open: true, ...opts })}
            onDeleteRoom={handleDeleteRoom}
            onDeletePeer={(p) => setPendingDeletePeer(p)}
            onRenameItem={(itemKey, title) => setRenameTarget({ itemKey, title })}
            onWorkspaceAction={handleWorkspaceAction}
            onOpenHiddenManager={() => setHiddenModalOpen(true)}
            onRefresh={refreshNow}
            onOpenRemote={() => setRemoteOpen(true)}
            onOpenSettings={() => setSettingsOpen(true)}
            onToast={showToast}
          />
          {/* Left Splitter Drag Handle (double-click resets to 268px) */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整左侧栏宽度"
            title="拖动调整宽度，双击恢复默认"
            onMouseDown={(e) => {
              e.preventDefault();
              startResize("left", e.clientX);
            }}
            onDoubleClick={() => {
              setSidebarWidth(268);
              try {
                localStorage.setItem("agent-bridge:sidebarWidth", "268");
              } catch {}
            }}
            className="group/resizer absolute top-0 -right-[3px] z-20 h-full w-[7px] cursor-col-resize"
          >
            <div
              className={`mx-auto h-full w-[2px] transition-colors ${
                draggingEdge === "left"
                  ? "bg-[var(--accent-ink)]"
                  : "bg-transparent group-hover/resizer:bg-[var(--border-strong)]"
              }`}
            />
          </div>
        </div>
      )}

      {/* STUDIO MODE CANVAS (Agent Identities & Team Presets) */}
      {appViewMode === "studio" && (
        <div className="hidden min-w-0 flex-1 overflow-hidden md:flex">
          <StudioView
            personas={state?.personas || []}
            teams={state?.teams || []}
            peers={peers}
            defaultWorkspaceDir={state?.defaultWorkspaceDir}
            modelCatalog={state?.modelCatalog}
            onRefresh={refreshNow}
            onRoomLaunched={(roomId) => {
              setAppViewMode("chat");
              selectRoom(roomId);
            }}
            onToast={showToast}
          />
        </div>
      )}

      {/* MAIN CONVERSATION STAGE (Desktop when in chat mode; Mobile when in detail screen) */}
      <main
        className={`flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)] ${
          mobileScreen === "home"
            ? "hidden"
            : ""
        } ${appViewMode === "studio" ? "md:hidden" : "md:flex"}`}
      >
        {/* Ultra-Minimal Single-Row Header */}
        <header className="workbench-header flex w-full min-w-0 items-center justify-between gap-3 overflow-hidden border-b border-[var(--border)] px-4 py-3.5 md:px-10">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
            {/* Mobile Back to Home */}
            <button
              type="button"
              onClick={() => setMobileScreen("home")}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg-sidebar)] text-[var(--ink)] md:hidden"
              title="返回列表"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>

            {/* Desktop Sidebar Collapse Toggle */}
            <button
              type="button"
              onClick={() => setSidebarHidden((v) => !v)}
              className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--muted)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)] md:flex"
              title={sidebarHidden ? "展开左侧栏" : "收起左侧栏"}
            >
              <PanelLeft className="h-4 w-4" />
            </button>

            <div className="min-w-0">
              <div className="truncate text-[16px] font-bold tracking-[-0.015em] text-[var(--ink)]">
                {activeRoom
                  ? activeRoom.title
                  : activePeer
                    ? activePeer.title
                    : "选择一个对话"}
              </div>
              <div className="hidden truncate text-[12px] text-[var(--muted)] md:block">
                {activeRoom
                  ? `${activeRoom.project || activeRoom.cwd} · ${activeRoom.turnCount || 0} 轮对话`
                  : activePeer
                    ? `${activePeer.client === "antigravity" ? "Antigravity" : "Codex"} · ${activePeer.project || activePeer.cwd || ""}`
                    : "Agent Bridge"}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* Context-Aware Segmented Switch: Live Room = [对话 | 总览], Native = [对话 | 传话] */}
            {activeRoom && (
              <div className="inline-flex rounded-full bg-[var(--bg-soft)] p-0.5 text-[12px]">
                <button
                  type="button"
                  onClick={() => setCenterView("chat")}
                  className={`rounded-full px-3 py-1 transition ${
                    centerView === "chat"
                      ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                      : "text-[var(--muted)]"
                  }`}
                >
                  对话
                </button>
                <button
                  type="button"
                  onClick={() => setCenterView("overview")}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 transition ${
                    centerView === "overview"
                      ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                      : "text-[var(--muted)]"
                  }`}
                >
                  <span>总览</span>
                  {(activeRoom.waitingHuman ||
                    activeRoom.lastAudit?.verdict === "WARN" ||
                    activeRoom.lastAudit?.verdict === "BLOCK") && (
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        activeRoom.lastAudit?.verdict === "BLOCK"
                          ? "bg-[var(--danger)]"
                          : "bg-amber-500"
                      }`}
                    />
                  )}
                </button>
              </div>
            )}

            {!activeRoom && activePeer && (
              <div className="inline-flex rounded-full bg-[var(--bg-soft)] p-0.5 text-[12px]">
                <button
                  type="button"
                  onClick={() => setCenterView("chat")}
                  className={`rounded-full px-3 py-1 transition ${
                    centerView === "chat"
                      ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                      : "text-[var(--muted)]"
                  }`}
                >
                  对话
                </button>
                <button
                  type="button"
                  onClick={() => setCenterView("bridge")}
                  className={`rounded-full px-3 py-1 transition ${
                    centerView === "bridge"
                      ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                      : "text-[var(--muted)]"
                  }`}
                >
                  传话
                </button>
              </div>
            )}

            {/* Native Git Diff Toggle Button */}
            {(activeRoom || activePeer) && currentParentCwd && (
              <button
                type="button"
                onClick={handleToggleGitDiff}
                title="右侧栏变更 Diff 与项目文件预览"
                className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition ${
                  gitDiffOpen
                    ? "bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
                    : "bg-[var(--bg-soft)] text-[var(--ink-2)] hover:text-[var(--ink)]"
                }`}
              >
                <GitBranch className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">文件 / Diff</span>
                {gitChangeCount > 0 && (
                  <span
                    className={`rounded-full px-1.5 text-[11px] font-semibold tabular-nums ${
                      gitDiffOpen ? "bg-white/20 text-white" : "bg-[var(--bg-surface)] text-[var(--ink)]"
                    }`}
                  >
                    {gitChangeCount}
                  </span>
                )}
              </button>
            )}

            {/* Side Thread Toggle Button */}
            {(activeRoom || activePeer) && (
              <button
                type="button"
                onClick={handleToggleSidePanel}
                title="侧边追问抽屉"
                className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition ${
                  sideOpen
                    ? "bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
                    : "bg-[var(--bg-soft)] text-[var(--ink-2)] hover:text-[var(--ink)]"
                }`}
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">侧边追问</span>
                {currentSideThreads.length > 0 && (
                  <span
                    className={`rounded-full px-1.5 text-[11px] font-semibold tabular-nums ${
                      sideOpen ? "bg-white/20 text-white" : "bg-[var(--bg-surface)] text-[var(--ink)]"
                    }`}
                  >
                    {currentSideThreads.length}
                  </span>
                )}
              </button>
            )}

            {/* Single Quiet '···' Button (tucks away A-/A+, MD, Approval, Archive IDs, Export, Delete) */}
            <button
              type="button"
              onClick={() => setMoreOpen(true)}
              title="详情、归档 ID 与阅读设置"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)] transition hover:opacity-80"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Conversation / Overview / Bridge Stream */}
        <MessageStream
          room={activeRoom}
          peer={activePeer}
          turns={turns}
          centerView={centerView}
          pendingApprovals={state?.pendingApprovals || []}
          pendingElicitations={state?.pendingElicitations || []}
          activeHandoff={activePeer ? state?.handoffs?.[activePeer.id] || null : null}
          onJumpToPeer={(peerId) => {
            const target = peers.find((p) => p.id === peerId);
            selectPeer(peerId, target);
          }}
          onElicitationResolved={() => refreshNow()}
          recentMessages={state?.recentMessages || []}
          peers={peers}
          mdPreview={mdPreview}
          uiStyle={uiStyle}
          onDecideApproval={async (id, decision, editedText) => {
            await postJson(`/api/approvals/${encodeURIComponent(id)}/decide`, {
              decision,
              ...(editedText !== undefined ? { editedText } : {}),
            });
            refreshNow();
          }}
          onSwitchToChat={() => setCenterView("chat")}
          onZoomImage={setZoomSrc}
          onQuote={handleAddQuote}
          onSideAsk={handleOpenSideAsk}
          onReuseText={(t) => setComposerExternalDraft({ id: Date.now(), text: t })}
          onRecallRoomMessage={async (msgId, text) => {
            if (!activeRoom) return;
            try {
              await deleteJson(
                `/api/rooms/${encodeURIComponent(activeRoom.id)}/messages/${encodeURIComponent(msgId)}`,
              );
              setComposerExternalDraft({ id: Date.now(), text });
              await refreshNow();
              showToast("已撤回未送达的插话并放回输入框");
            } catch (err) {
              showToast(err instanceof Error ? err.message : "撤回失败");
            }
          }}
          onAskOtherAgent={(targetAgent, quote) => {
            handleAddQuote(quote);
            setComposerExternalDraft({
              id: Date.now(),
              text: targetAgent === "codex" ? "@Codex " : "@Gemini ",
            });
          }}
          onRetryFailed={async () => {
            if (!activeRoom) return;
            await postJson(`/api/rooms/${encodeURIComponent(activeRoom.id)}/continue`, {});
            refreshNow();
          }}
          onToast={showToast}
          hasMoreHistory={hasMoreHistory}
          remainingHistoryCount={remainingHistoryCount}
          loadingMoreHistory={loadingMoreHistory}
          onLoadMoreHistory={handleLoadMoreHistory}
        />

        {/* Restrained Floating Composer */}
        {(activeRoom || activePeer) && (
          <Composer
            room={activeRoom}
            peer={activePeer}
            peers={peers}
            modes={modes}
            activeMode={activeMode}
            modelCatalog={state?.modelCatalog}
            personas={state?.personas || []}
            roomTarget={roomTarget}
            quotes={composerQuotes}
            onRemoveQuote={(idx) =>
              setComposerQuotes((prev) => prev.filter((_, i) => i !== idx))
            }
            onClearQuotes={() => setComposerQuotes([])}
            onRoomTargetChange={handleRoomTargetChange}
            onModeChange={async (modeId) => {
              await postJson("/api/mode", { modeId });
              refreshNow();
            }}
            onUpdateRoomIdentities={async (assignments) => {
              if (!activeRoom) return;
              await updateRoomIdentitiesApi(activeRoom.id, { personaAssignments: assignments });
              await refreshNow();
              showToast("已更新当前房间的 Agent 身份");
            }}
            onOpenStudio={() => setAppViewMode("studio")}
            onUpdateRoomConfig={async (patch) => {
              if (!activeRoom) return;
              const res = await postJson<{ room?: { allowAgentMentions?: boolean } }>(
                `/api/rooms/${encodeURIComponent(activeRoom.id)}/config`,
                patch,
              );
              await refreshNow();
              if (typeof patch.allowAgentMentions === "boolean") {
                if (typeof res?.room?.allowAgentMentions !== "boolean") {
                  showToast("后端仍为旧进程，请先运行 npm run server:restart 后刷新");
                } else {
                  showToast(
                    patch.allowAgentMentions
                      ? "已开启互 @ 自动接力"
                      : "已锁定单端：对方回复不会自动唤醒另一方",
                  );
                }
              } else {
                showToast("已保存本畅聊室的模型与档位");
              }
            }}
            peerConfig={activePeer ? peerConfigsMap[activePeer.id] : undefined}
            onUpdatePeerConfig={
              activePeer ? (patch) => handleUpdatePeerConfig(activePeer.id, patch) : undefined
            }
            onSend={handleSend}
            onCompact={handleCompact}
            onContinueRoom={async () => {
              if (!activeRoom) return;
              await postJson(`/api/rooms/${encodeURIComponent(activeRoom.id)}/continue`, {});
              refreshNow();
            }}
            onStopRoom={async () => {
              if (activeRoom) {
                await postJson(`/api/rooms/${encodeURIComponent(activeRoom.id)}/stop`, {});
                refreshNow();
                return;
              }
              if (activePeer?.client === "antigravity") {
                await stopNativeSession(activePeer.id);
                showToast("已停止当前回复");
                refreshNow();
              }
            }}
            externalDraft={composerExternalDraft}
            uiStyle={uiStyle}
          />
        )}
      </main>

      {/* Native Git Diff Review Panel */}
      {(activeRoom || activePeer) && (
        <GitDiffPanel
          open={gitDiffOpen}
          cwd={currentParentCwd}
          desktopWidth={sideWidth}
          resizing={draggingEdge === "right"}
          onStartResize={(clientX) => startResize("right", clientX)}
          onResetWidth={() => {
            setSideWidth(380);
            try {
              localStorage.setItem("agent-bridge:sideWidth", "380");
            } catch {}
          }}
          onClose={() => setGitDiffOpen(false)}
          onToast={showToast}
          onCountChange={setGitChangeCount}
        />
      )}

      {/* Side Thread Docked Split Panel / Slide-Over Drawer (形态 A) */}
      {(activeRoom || activePeer) && (
        <SideThreadPanel
          open={sideOpen}
          parentTitle={currentParentTitle}
          threads={currentSideThreads}
          activeThreadId={activeSideThreadId}
          draftQuote={sideDraftQuote}
          draftAgent={sideDraftAgent}
          modelCatalog={state?.modelCatalog}
          mdPreview={mdPreview}
          desktopWidth={sideWidth}
          resizing={draggingEdge === "right"}
          onStartResize={(clientX) => startResize("right", clientX)}
          onResetWidth={() => {
            setSideWidth(380);
            try {
              localStorage.setItem("agent-bridge:sideWidth", "380");
            } catch {}
          }}
          onClose={() => setSideOpen(false)}
          onSelectThread={(id) => {
            setActiveSideThreadId(id);
            if (id) setSideDraftQuote(null);
          }}
          onDraftAgentChange={setSideDraftAgent}
          onClearDraftQuote={() => setSideDraftQuote(null)}
          onStartNewDraft={() => {
            setActiveSideThreadId(null);
            setSideDraftQuote(null);
          }}
          onCreateAndSend={async ({ agent, text, anchorQuote, model, effort, mode }) => {
            const res = await postJson<{ thread?: { id: string } }>("/api/side-threads", {
              parentKey: currentParentKey,
              parentTitle: currentParentTitle,
              cwd: currentParentCwd,
              agent,
              anchorQuote,
              text,
              model,
              effort,
              mode,
            });
            setSideDraftQuote(null);
            await refreshNow();
            if (res.thread?.id) setActiveSideThreadId(res.thread.id);
          }}
          onSendFollowUp={async (threadId, { agent, text, model, effort, mode }) => {
            await postJson(`/api/side-threads/${encodeURIComponent(threadId)}/message`, {
              agent,
              text,
              model,
              effort,
              mode,
            });
            refreshNow();
          }}
          onStopThread={async (threadId) => {
            await postJson(`/api/side-threads/${encodeURIComponent(threadId)}/stop`, {});
            refreshNow();
          }}
          onCompactThread={async (threadId) => {
            try {
              await postJson(`/api/side-threads/${encodeURIComponent(threadId)}/compact`, {});
              refreshNow();
              showToast("侧边追问上下文已压缩");
            } catch (err) {
              showToast(err instanceof Error ? err.message : "侧边压缩失败");
            }
          }}
          onDeleteThread={async (threadId) => {
            await deleteJson(`/api/side-threads/${encodeURIComponent(threadId)}`);
            setActiveSideThreadId(null);
            showToast("侧边追问已移入回收站");
            refreshNow();
          }}
          onBringToMain={(quote) => {
            setComposerQuotes((prev) => [...prev.slice(-5), quote]);
            showToast("已作为引用带回主输入框");
          }}
          onToast={showToast}
          onZoomImage={setZoomSrc}
        />
      )}

      {/* Slide-Over Current Session Details Drawer ('···') */}
      <MoreDrawer
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        room={activeRoom}
        peer={activePeer}
        workspacePrefs={workspacePrefs}
        onRenameItem={(itemKey, title) => setRenameTarget({ itemKey, title })}
        onWorkspaceAction={handleWorkspaceAction}
        onDeleteRoom={handleDeleteRoom}
        onHistoryChanged={async (sessionKey) => {
          await refreshNow();
          if (sessionKey && activePeer) {
            selectPeer(sessionKey, { ...activePeer, id: sessionKey, sessionId: sessionKey.slice(sessionKey.indexOf(":") + 1), title: `${activePeer.title} · 分支`, state: "idle" });
          } else if (selectedPeerId) {
            const res = await fetchTranscript(selectedPeerId, turnLimit, loadAllTurns);
            setTurns(res.turns);
            setTranscriptMeta({ total: res.total, hasMore: res.hasMore });
          }
          setMoreOpen(false);
        }}
        onOpenRoomTool={(tool) => setRoomToolModal(tool)}
        onHandoffCreated={async (sessionKey, targetClient) => {
          await refreshNow();
          if (sessionKey) {
            selectPeer(sessionKey, {
              id: sessionKey,
              client: targetClient,
              sessionId: sessionKey.slice(sessionKey.indexOf(":") + 1),
              title: `${activePeer?.title || "交接会话"} · 交接`,
              cwd: activePeer?.cwd || "",
              project: activePeer?.project || "",
              state: "active",
            });
          }
          setMoreOpen(false);
        }}
        onDeletePeer={(p) => setPendingDeletePeer(p)}
        onToast={showToast}
      />

      {/* Unified Global Settings Modal (bottom-left gear icon) */}
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        theme={theme}
        uiStyle={uiStyle}
        fontSize={fontSize}
        mdPreview={mdPreview}
        hudDisplayMode={state?.hudDisplayMode || "notch"}
        defaultWorkspaceDir={state?.defaultWorkspaceDir || "~/.agent-bridge/workspaces"}
        globalRequireApproval={Boolean(state?.globalRequireApproval)}
        modes={modes}
        activeModeId={activeMode.id}
        hiddenProjectCount={(workspacePrefs.hiddenProjects || []).length}
        agyRuntime={state?.acpCapabilities?.agyRuntime || null}
        onToggleTheme={setAppTheme}
        onChangeUiStyle={setAppUiStyle}
        onChangeFontSize={changeFontSize}
        onToggleMdPreview={toggleMdPreview}
        onChangeHudDisplayMode={async (mode) => {
          await postJson("/api/mode", { hudDisplayMode: mode });
          refreshNow();
          showToast(
            mode === "notch"
              ? "已切回刘海双胶囊"
              : mode === "floating"
                ? "已切换为双弧悬浮球（整球可拖动）"
                : "已切换为仅菜单栏（随时可按 ⌥⇧B 唤出）",
          );
        }}
        onChangeDefaultWorkspaceDir={async (dir) => {
          await postJson("/api/mode", { defaultWorkspaceDir: dir });
          await refreshNow();
          showToast(dir ? `默认工作目录已更新为 ${dir}` : "已恢复默认工作目录 (~/.agent-bridge/workspaces)");
        }}
        onToggleGlobalApproval={async (v) => {
          await postJson("/api/mode", { globalRequireApproval: v });
          refreshNow();
        }}
        onChangeMode={async (modeId) => {
          await postJson("/api/mode", { modeId });
          refreshNow();
          const m = modes.find((x) => x.id === modeId);
          showToast(`默认协作模式已切为「${m?.name || modeId}」`);
        }}
        onOpenHiddenProjects={() => {
          setSettingsOpen(false);
          setHiddenModalOpen(true);
        }}
        onRefreshState={refreshNow}
        onToast={showToast}
      />

      {/* Modals */}
      <NewSessionModal
        open={newModal.open}
        initialTab={newModal.tab}
        initialCwd={newModal.cwd}
        initialProjectId={newModal.projectId}
        defaultWorkspaceDir={state?.defaultWorkspaceDir || "~/.agent-bridge/workspaces"}
        peers={peers}
        modes={modes}
        activeModeId={activeMode.id}
        onClose={() => setNewModal({ open: false })}
        onCreateRoom={async (payload) => {
          const res = await postJson<{ room?: { id: string } }>("/api/rooms", payload);
          await refreshNow();
          if (res.room?.id) selectRoom(res.room.id);
          showToast("双端畅聊室已创建");
        }}
        onCreateNative={async (payload) => {
          const res = await postJson<{ peerId?: string }>("/api/sessions/new", payload);
          await refreshNow();
          if (res.peerId) selectPeer(res.peerId);
          showToast("原厂会话已创建");
        }}
      />

      <RemoteQrModal open={remoteOpen} onClose={() => setRemoteOpen(false)} onToast={showToast} />

      <ConfirmDialog
        open={Boolean(pendingDeleteId)}
        title="移入回收站？"
        description="房间聊天记录会保留在 ~/.agent-bridge/rooms/.trash/，随时可恢复；项目代码和原厂会话不受影响。"
        confirmLabel="移入回收站"
        destructive
        onCancel={() => setPendingDeleteId(null)}
        onConfirm={confirmDeleteRoom}
      />

      <ConfirmDialog
        open={Boolean(pendingDeletePeer)}
        title="永久删除这条 Codex 对话？"
        description={`将调用官方 codex delete 永久删除「${pendingDeletePeer?.title || ""}」，不可恢复。如果只想暂时收起，建议使用「归档」。`}
        confirmLabel="确认永久删除"
        destructive
        onCancel={() => setPendingDeletePeer(null)}
        onConfirm={confirmDeletePeer}
      />

      <PromptDialog
        open={Boolean(renameTarget)}
        title="重命名对话"
        initialValue={renameTarget?.title || ""}
        placeholder="输入新的对话标题…"
        confirmLabel="保存标题"
        onCancel={() => setRenameTarget(null)}
        onConfirm={handleRenameConfirm}
      />

      <HiddenProjectsModal
        open={hiddenModalOpen}
        allProjects={allProjects}
        onClose={() => setHiddenModalOpen(false)}
        onToggleProject={(project, nextVisible) =>
          handleWorkspaceAction(
            { action: nextVisible ? "unhideProject" : "hideProject", project },
            nextVisible ? `已恢复显示「${project}」` : `已隐藏「${project}」`,
          )
        }
        onUnhideAll={() =>
          handleWorkspaceAction({ action: "unhideAllProjects" }, "已恢复显示全部项目")
        }
      />

      <Toast message={toastMsg} />

      <FilePreviewModal
        filePath={previewFilePath}
        onClose={() => setPreviewFilePath(null)}
        onToast={showToast}
      />

      <PinnedRulesModal
        open={roomToolModal === "rules"}
        room={activeRoom}
        onClose={() => setRoomToolModal(null)}
        onSaved={refreshNow}
        onToast={showToast}
      />

      <RoomAuditModal
        open={roomToolModal === "audit"}
        room={activeRoom}
        modelCatalog={state?.modelCatalog}
        onClose={() => setRoomToolModal(null)}
        onCompleted={refreshNow}
        onBringToMain={(quote) => setComposerQuotes((prev) => [...prev.slice(-5), quote])}
        onToast={showToast}
      />

      <FreshHandoffModal
        open={roomToolModal === "fresh"}
        room={activeRoom}
        onClose={() => setRoomToolModal(null)}
        onCreated={async (newId) => {
          await refreshNow();
          selectRoom(newId);
        }}
        onToast={showToast}
      />

      {/* Image Lightbox */}
      {zoomSrc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6 backdrop-blur-xs"
          onClick={() => setZoomSrc(null)}
        >
          <button
            type="button"
            onClick={() => setZoomSrc(null)}
            className="absolute top-5 right-5 flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-white"
          >
            <X className="h-5 w-5" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={zoomSrc}
            alt="preview"
            className="max-h-[90dvh] max-w-[92vw] rounded-2xl object-contain"
          />
        </div>
      )}
    </div>
  );
}
