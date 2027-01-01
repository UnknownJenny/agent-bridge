"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  AtSign,
  Bookmark,
  ChevronDown,
  Forward,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Paperclip,
  Play,
  Quote,
  SlidersHorizontal,
  Square,
  X,
} from "lucide-react";
import type {
  AgentPersona,
  AttachedImage,
  BridgeMode,
  BridgePeer,
  BridgeRoom,
  ModelCatalog,
  QuoteItem,
  RoomTarget,
} from "@/lib/types";
import { fmtTokens, formatModelLabel, uploadImageFile } from "@/lib/api";
import { useVoiceInput } from "@/lib/useVoiceInput";
import { AgentAvatar } from "./AgentAvatar";
import { ContextRing } from "./ContextRing";
import { ComposerModelPopover, ComposerUsagePopover } from "./ComposerPopovers";
import { PhrasesModal } from "./PhrasesModal";

interface ComposerProps {
  room: BridgeRoom | null;
  peer: BridgePeer | null;
  peers: BridgePeer[];
  modes: BridgeMode[];
  activeMode: BridgeMode;
  modelCatalog?: ModelCatalog;
  personas?: AgentPersona[];
  roomTarget: RoomTarget;
  quotes: QuoteItem[];
  onRemoveQuote: (index: number) => void;
  onClearQuotes: () => void;
  onRoomTargetChange: (t: RoomTarget) => void;
  onModeChange: (modeId: string) => void;
  onUpdateRoomConfig: (patch: {
    agyModel?: string;
    agyEffort?: string;
    agyMode?: string;
    codexModel?: string;
    codexEffort?: string;
    codexMode?: string;
    allowAgentMentions?: boolean;
  }) => Promise<void>;
  onUpdateRoomIdentities?: (assignments: Record<string, string | null>) => Promise<void>;
  onOpenStudio?: () => void;
  peerConfig?: { model?: string; effort?: string; mode?: string };
  onUpdatePeerConfig?: (patch: { model?: string; effort?: string; mode?: string }) => void;
  onSend: (payload: {
    text: string;
    images: string[];
    mentions: string[];
    quotes: QuoteItem[];
  }) => Promise<void>;
  onCompact?: (target?: RoomTarget) => Promise<void>;
  onContinueRoom: () => Promise<void>;
  onStopRoom: () => Promise<void>;
  externalDraft?: { id: number; text: string } | null;
  uiStyle?: "bridge" | "codex";
}

type MentionEntry =
  | {
      kind: "agent";
      id: string;
      insert: string;
      label: string;
      description: string;
      agent: "codex" | "antigravity" | "both";
      keywords: string;
    }
  | {
      kind: "peer";
      id: string;
      peer: BridgePeer;
    };

const ROOM_AGENT_MENTIONS: Array<Extract<MentionEntry, { kind: "agent" }>> = [
  {
    kind: "agent",
    id: "__agent_codex__",
    insert: "@Codex ",
    label: "@Codex",
    description: "点名 Codex 回答本轮（不触发自动接力）",
    agent: "codex",
    keywords: "codex gpt openai",
  },
  {
    kind: "agent",
    id: "__agent_gemini__",
    insert: "@Gemini ",
    label: "@Gemini",
    description: "点名 Antigravity / Gemini 回答本轮",
    agent: "antigravity",
    keywords: "gemini agy antigravity",
  },
  {
    kind: "agent",
    id: "__agent_both__",
    insert: "@双端 ",
    label: "@双端",
    description: "由 Antigravity 与 Codex 双端自动接力",
    agent: "both",
    keywords: "both all 双端 接力",
  },
];

export function Composer({
  room,
  peer,
  peers,
  modes,
  activeMode,
  modelCatalog,
  personas = [],
  roomTarget,
  quotes,
  onRemoveQuote,
  onClearQuotes,
  onRoomTargetChange,
  onModeChange,
  onUpdateRoomConfig,
  onUpdateRoomIdentities,
  onOpenStudio,
  peerConfig,
  onUpdatePeerConfig,
  onSend,
  onCompact,
  onContinueRoom,
  onStopRoom,
  externalDraft,
  uiStyle = "bridge",
}: ComposerProps) {
  const draftKey = `agent-bridge:draft:${room?.id || peer?.id || "__global__"}`;
  const [text, setText] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [images, setImages] = useState<AttachedImage[]>([]);
  const [mentions, setMentions] = useState<string[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [compacting, setCompacting] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [usageMenuOpen, setUsageMenuOpen] = useState(false);
  const [modelTab, setModelTab] = useState<"antigravity" | "codex">("antigravity");
  const [phrasesOpen, setPhrasesOpen] = useState(false);
  const [sending, setSending] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modeMenuRef = useRef<HTMLDivElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const usageMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!modeMenuOpen && !modelMenuOpen && !usageMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (modeMenuOpen && modeMenuRef.current && !modeMenuRef.current.contains(target)) {
        setModeMenuOpen(false);
      }
      if (modelMenuOpen && modelMenuRef.current && !modelMenuRef.current.contains(target)) {
        setModelMenuOpen(false);
      }
      if (usageMenuOpen && usageMenuRef.current && !usageMenuRef.current.contains(target)) {
        setUsageMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setModeMenuOpen(false);
        setModelMenuOpen(false);
        setUsageMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [modeMenuOpen, modelMenuOpen, usageMenuOpen]);

  // Restore draft per room/peer
  useEffect(() => {
    try {
      setText(localStorage.getItem(draftKey) || "");
    } catch {
      setText("");
    }
    setMentionQuery(null);
    setSlashQuery(null);
    setModeMenuOpen(false);
    setModelMenuOpen(false);
    setUsageMenuOpen(false);
  }, [draftKey]);

  // Keep model tab synced when user targets a specific speaker
  useEffect(() => {
    if (roomTarget === "codex") setModelTab("codex");
    else if (roomTarget === "antigravity") setModelTab("antigravity");
  }, [roomTarget]);

  // Auto-resize textarea cleanly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const minH = expanded ? 240 : 48;
    const maxH = expanded ? 440 : 280;
    el.style.height = "auto";
    el.style.height = `${Math.max(minH, Math.min(maxH, el.scrollHeight))}px`;
  }, [text, expanded]);

  // Apply externally injected draft (e.g., reuse message or @other agent follow-up)
  const lastExternalDraftIdRef = useRef<number>(0);
  useEffect(() => {
    if (!externalDraft || externalDraft.id === lastExternalDraftIdRef.current) return;
    lastExternalDraftIdRef.current = externalDraft.id;
    setText(externalDraft.text);
    try {
      localStorage.setItem(draftKey, externalDraft.text);
    } catch {}
    setMentionQuery(null);
    setSlashQuery(null);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
  }, [externalDraft, draftKey]);

  const mentionCandidates = useMemo<MentionEntry[]>(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    const agentItems: MentionEntry[] = room
      ? ROOM_AGENT_MENTIONS.filter(
          (a) =>
            !q ||
            a.label.toLowerCase().includes(q) ||
            a.keywords.includes(q) ||
            a.description.toLowerCase().includes(q),
        )
      : [];
    const peerItems: MentionEntry[] = peers
      .filter((p) => p.id !== peer?.id && !mentions.includes(p.id))
      .filter(
        (p) =>
          !q ||
          (p.title || "").toLowerCase().includes(q) ||
          (p.project || "").toLowerCase().includes(q) ||
          p.client.toLowerCase().includes(q),
      )
      .slice(0, 6)
      .map((p) => ({ kind: "peer", id: p.id, peer: p }));
    return [...agentItems, ...peerItems];
  }, [mentionQuery, room, peers, peer?.id, mentions]);

  const slashCandidates = useMemo(() => {
    if (slashQuery === null) return [];
    const q = slashQuery.toLowerCase();
    const isCodexOnly =
      (room && roomTarget === "codex") || (!room && peer?.client === "codex");
    const agyList = modelCatalog?.antigravity?.slashCommands?.length
      ? modelCatalog.antigravity.slashCommands
      : [
          { name: "compact", description: "压缩上下文，摘要历史释放窗口" },
          { name: "plan", description: "先做详细规划再动手执行" },
          { name: "goal", description: "持续推进直到彻底达成目标" },
          { name: "grill-me", description: "通过交互提问对齐设计决策" },
          { name: "boost", description: "深度思考与严谨多角度验证" },
        ];
    const cdxList = modelCatalog?.codex?.slashCommands?.length
      ? modelCatalog.codex.slashCommands
      : [{ name: "compact", description: "原生压缩当前 Codex 会话上下文，释放窗口" }];
    const base = isCodexOnly ? cdxList : agyList;
    return base
      .filter(
        (cmd) =>
          !q ||
          cmd.name.toLowerCase().includes(q) ||
          cmd.description.toLowerCase().includes(q),
      )
      .slice(0, 8);
  }, [slashQuery, room, roomTarget, peer?.client, modelCatalog]);

  const updateText = (val: string) => {
    setText(val);
    try {
      localStorage.setItem(draftKey, val);
    } catch {}
    const sm = val.match(/^\/([a-z0-9_-]*)$/i);
    if (sm) {
      setSlashQuery(sm[1]);
      setSlashIndex(0);
      setMentionQuery(null);
      return;
    }
    setSlashQuery(null);
    const m = val.match(/@([^\s@]*)$/);
    if (m) {
      setMentionQuery(m[1]);
      setMentionIndex(0);
    } else {
      setMentionQuery(null);
    }
  };

  const pickSlashCommand = (name: string) => {
    const filled = name === "compact" ? "/compact" : `/${name} `;
    setText(filled);
    try {
      localStorage.setItem(draftKey, filled);
    } catch {}
    setSlashQuery(null);
    textareaRef.current?.focus();
  };

  const triggerCompact = async (target?: RoomTarget) => {
    if (!onCompact || compacting) return;
    setCompacting(true);
    try {
      await onCompact(target);
      setUsageMenuOpen(false);
    } finally {
      setCompacting(false);
    }
  };

  const pickMention = (entry: MentionEntry) => {
    if (entry.kind === "agent") {
      const nextText = text.replace(/@([^\s@]*)$/, entry.insert);
      setText(nextText);
      try {
        localStorage.setItem(draftKey, nextText);
      } catch {}
      setMentionQuery(null);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
      return;
    }
    const p = entry.peer;
    setMentions((prev) => (prev.includes(p.id) ? prev : [...prev, p.id]));
    const cleaned = text.replace(/@([^\s@]*)$/, "");
    updateText(cleaned);
    setMentionQuery(null);
    textareaRef.current?.focus();
  };

  const handleFiles = async (fileList: FileList | File[]) => {
    for (const f of Array.from(fileList)) {
      if (!f.type.startsWith("image/")) continue;
      try {
        const up = await uploadImageFile(f);
        setImages((prev) => [...prev, up]);
      } catch {}
    }
  };

  const prevQuoteCountRef = useRef(0);
  useEffect(() => {
    if (quotes.length > prevQuoteCountRef.current) {
      textareaRef.current?.focus();
    }
    prevQuoteCountRef.current = quotes.length;
  }, [quotes.length]);

  const voice = useVoiceInput({
    getCurrentText: () => textRef.current,
    onTextChange: (nextVal) => {
      setText(nextVal);
      try {
        localStorage.setItem(draftKey, nextVal);
      } catch {}
    },
  });

  // Auto-dismiss voice error banner after 4.5s
  useEffect(() => {
    if (!voice.error) return;
    const t = setTimeout(() => voice.clearError(), 4500);
    return () => clearTimeout(t);
  }, [voice.error, voice.clearError]);

  const handleSubmit = async () => {
    if (voice.listening) voice.stop();
    const trimmed = text.trim();
    if ((!trimmed && images.length === 0 && quotes.length === 0) || sending) return;
    setSending(true);
    try {
      await onSend({
        text: trimmed || (quotes.length > 0 ? "请针对以上引用内容进一步说明。" : "请查看附带的图片"),
        images: images.map((i) => i.path),
        mentions,
        quotes,
      });
      setText("");
      setImages([]);
      setMentions([]);
      onClearQuotes();
      setExpanded(false);
      setMentionQuery(null);
      setSlashQuery(null);
      try {
        localStorage.removeItem(draftKey);
      } catch {}
    } finally {
      setSending(false);
    }
  };

  const isRunning = Boolean(
    room?.status === "running" ||
      (!room && peer?.client === "antigravity" && peer?.state === "running"),
  );
  const lastCompletedAgent = room
    ? [...(room.messages || [])]
        .reverse()
        .find((m) => (m.sender === "codex" || m.sender === "antigravity") && !m.failed && !m.streaming)
    : null;
  const allowRelay = room ? room.allowAgentMentions !== false : true;
  const canContinue = Boolean(
    room &&
      !isRunning &&
      (room.needsContinue || (allowRelay && lastCompletedAgent)),
  );
  const nextRelayTargetName =
    lastCompletedAgent?.sender === "codex" ? "Antigravity" : "Codex";

  const activeSpeaker: "antigravity" | "codex" =
    roomTarget === "codex" ? "codex" : "antigravity";
  const speakerName = activeSpeaker === "codex" ? "Codex" : "Agy";
  const targetLabel = allowRelay ? speakerName : `仅 ${speakerName}`;

  // Effective model / tier / context usage summary
  const agyCat = modelCatalog?.antigravity;
  const cdxCat = modelCatalog?.codex;
  const curAgyModel = room?.agyModel || agyCat?.defaultModel || "gemini-4-neon";
  const curAgyEffort = room?.agyEffort || agyCat?.defaultEffort || "high";
  const curAgyMode = room?.agyMode || agyCat?.defaultMode || "default";
  const curCdxModel = room?.codexModel || cdxCat?.defaultModel || "gpt-6.1-sol";
  const curCdxEffort = room?.codexEffort || cdxCat?.defaultEffort || "medium";
  const curCdxMode = room?.codexMode || cdxCat?.defaultMode || "danger-full-access";

  const agyModelName =
    agyCat?.models.find((m) => m.value === curAgyModel)?.name || formatModelLabel(curAgyModel);
  const cdxModelName =
    cdxCat?.models.find((m) => m.value === curCdxModel)?.name || formatModelLabel(curCdxModel);

  const shortEffort = (e?: string) =>
    e === "xhigh" ? "Extra" : e ? e.charAt(0).toUpperCase() + e.slice(1) : "";

  const hasPlan =
    room &&
    ((roomTarget !== "codex" && curAgyMode === "plan") ||
      (roomTarget !== "antigravity" && curCdxMode === "plan"));

  const modelPillLabel = room
    ? roomTarget === "antigravity"
      ? `${agyModelName} · ${shortEffort(curAgyEffort)}${curAgyMode === "plan" ? " · Plan" : ""}`
      : roomTarget === "codex"
        ? `${cdxModelName} · ${shortEffort(curCdxEffort)}${curCdxMode === "plan" ? " · Plan" : ""}`
        : hasPlan
          ? "模型与档位 · Plan"
          : "模型与档位"
    : peer
      ? (() => {
          const effModel = peerConfig?.model || peer.model;
          const effEffort = peerConfig?.effort || peer.reasoningEffort;
          const effMode = peerConfig?.mode;
          return `${formatModelLabel(effModel)}${effEffort ? ` · ${shortEffort(effEffort)}` : ""}${effMode === "plan" ? " · Plan" : ""}`;
        })()
      : "模型";

  // Unified context window usage calculation (for ContextRing)
  const usageSummary = useMemo(() => {
    if (room) {
      const au = room.usage?.antigravity;
      const cu = room.usage?.codex;
      const pick =
        roomTarget === "antigravity"
          ? au
          : roomTarget === "codex"
            ? cu
            : (au?.updatedAtMs || 0) >= (cu?.updatedAtMs || 0)
              ? au || cu
              : cu || au;
      if (!pick || !pick.used) return null;
      const size = pick.size || 1048576;
      const pct = Math.min(100, Math.round((pick.used / size) * 100));
      return { used: pick.used, size, pct, agy: au, codex: cu };
    }
    if (peer?.usage && (peer.usage.contextTokens || peer.usage.totalTokens)) {
      const used = peer.usage.contextTokens || peer.usage.totalTokens || 0;
      const size =
        peer.usage.contextWindow ||
        (peer.client === "codex"
          ? cdxCat?.models.find((m) => m.value === peer.model)?.contextWindow || 500000
          : /claude/i.test(peer.model || "")
            ? 200000
            : 1048576);
      const pct = Math.min(100, Math.round((used / size) * 100));
      return { used, size, pct, peerUsage: peer.usage };
    }
    return null;
  }, [room, roomTarget, peer, cdxCat]);

  const codexEffortOptions = useMemo(() => {
    const m = cdxCat?.models.find((x) => x.value === curCdxModel);
    const allowed = m?.efforts?.length ? m.efforts : ["low", "medium", "high", "xhigh"];
    return allowed.map((v) => ({
      value: v,
      name: cdxCat?.efforts.find((e) => e.value === v)?.name || shortEffort(v),
    }));
  }, [cdxCat, curCdxModel]);

  return (
    <div className="px-4 pb-[calc(14px+env(safe-area-inset-bottom,0px))] pt-2 md:px-14 lg:px-24">
      <div className="relative mx-auto w-full max-w-[740px]">
        {/* / Slash Command Autocomplete Popover */}
        {slashQuery !== null && slashCandidates.length > 0 && (
          <div className="absolute bottom-full left-0 right-0 z-30 mb-2 max-h-64 overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1.5 shadow-xl">
            <div className="px-2.5 pb-1 pt-0.5 text-[11px] font-semibold text-[var(--muted)]">
              原厂斜杠指令
            </div>
            {slashCandidates.map((cmd, idx) => (
              <button
                key={cmd.name}
                type="button"
                onClick={() => pickSlashCommand(cmd.name)}
                className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-[12.5px] transition ${
                  idx === slashIndex
                    ? "bg-[var(--bg-soft)] text-[var(--ink)]"
                    : "text-[var(--ink-2)] hover:bg-[var(--bg-soft)]/60"
                }`}
              >
                <span className="shrink-0 font-mono font-semibold text-[var(--ink)]">
                  /{cmd.name}
                </span>
                <span className="truncate text-[11.5px] text-[var(--muted)]">
                  {cmd.description}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* @ Mention Autocomplete Popover (Direct @Codex/@Gemini + Cross-Session Context) */}
        {mentionQuery !== null && mentionCandidates.length > 0 && (
          <div className="absolute bottom-full left-0 right-0 z-30 mb-2 max-h-72 overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-1.5 shadow-xl">
            {mentionCandidates.map((entry, idx) => {
              const showAgentHeader = idx === 0 && entry.kind === "agent";
              const showPeerHeader =
                entry.kind === "peer" && (idx === 0 || mentionCandidates[idx - 1]?.kind === "agent");
              return (
                <React.Fragment key={entry.id}>
                  {showAgentHeader && (
                    <div className="px-2.5 pb-1 pt-0.5 text-[11px] font-semibold text-[var(--muted)]">
                      点名 Agent 回答
                    </div>
                  )}
                  {showPeerHeader && (
                    <div
                      className={`px-2.5 pb-1 text-[11px] font-semibold text-[var(--muted)] ${
                        idx > 0 ? "mt-1 border-t border-[var(--border)] pt-1.5" : "pt-0.5"
                      }`}
                    >
                      引用其他对话上下文
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => pickMention(entry)}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[12.5px] transition ${
                      idx === mentionIndex
                        ? "bg-[var(--bg-soft)] text-[var(--ink)]"
                        : "text-[var(--ink-2)] hover:bg-[var(--bg-soft)]/60"
                    }`}
                  >
                    {entry.kind === "agent" ? (
                      <>
                        <span className="flex items-center gap-2 font-semibold text-[var(--ink)]">
                          {entry.agent === "both" ? (
                            <span className="flex h-5 w-5 items-center justify-center rounded-md bg-[var(--bg-sidebar)] text-[11px]">
                              ⚡
                            </span>
                          ) : (
                            <AgentAvatar agent={entry.agent} size="xs" />
                          )}
                          <span>{entry.label}</span>
                        </span>
                        <span className="truncate text-[11.5px] text-[var(--muted)]">
                          {entry.description}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="truncate font-medium">
                          {entry.peer.client === "antigravity" ? "Agy" : "Codex"} · {entry.peer.title}
                        </span>
                        <span className="shrink-0 text-[11px] text-[var(--muted)]">
                          {entry.peer.project || ""}
                        </span>
                      </>
                    )}
                  </button>
                </React.Fragment>
              );
            })}
          </div>
        )}

        {/* Speaker & Auto-Relay Popover (click-outside & Escape aware) */}
        {modeMenuOpen && room && (
          <div
            ref={modeMenuRef}
            className="absolute bottom-full left-0 z-30 mb-2 w-72 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 shadow-xl space-y-3"
          >
            <div className="space-y-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-[var(--muted)]">默认发言方</span>
                  <span className="text-[10.5px] text-[var(--muted)]">正文 @ 随时覆盖</span>
                </div>
                <div className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--bg-soft)] p-1">
                  {(
                    [
                      ["antigravity", "Antigravity"],
                      ["codex", "Codex"],
                    ] as ["antigravity" | "codex", string][]
                  ).map(([t, l]) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => {
                        onRoomTargetChange(t);
                        setModeMenuOpen(false);
                      }}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[11.5px] transition ${
                        activeSpeaker === t
                          ? "bg-[var(--charcoal)] font-semibold text-[var(--charcoal-fg)]"
                          : "text-[var(--ink-2)] hover:text-[var(--ink)]"
                      }`}
                    >
                      <AgentAvatar agent={t} size="xs" />
                      {l}
                    </button>
                  ))}
                </div>
              </div>

              {/* Per-Room Agent Identity Quick Assign */}
              {onUpdateRoomIdentities && personas.length > 0 && (
                <div className="space-y-2 border-t border-[var(--border)] pt-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-[var(--muted)]">当前房间身份</span>
                    {onOpenStudio && (
                      <button
                        type="button"
                        onClick={() => {
                          setModeMenuOpen(false);
                          onOpenStudio();
                        }}
                        className="text-[10.5px] font-medium text-[var(--ink-2)] hover:text-[var(--ink)]"
                      >
                        去工作台管理 →
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(["antigravity", "codex"] as const).map((agentKey) => {
                      const curId = room.agentIdentities?.[agentKey]?.id || "";
                      const curName = room.agentIdentities?.[agentKey]?.name || "";
                      const options = personas.filter(
                        (p) => p.agent === agentKey || p.agent === "any",
                      );
                      return (
                        <label key={agentKey} className="space-y-1">
                          <span className="flex items-center gap-1 text-[10.5px] text-[var(--muted)]">
                            <AgentAvatar agent={agentKey} size="xs" />
                            {agentKey === "antigravity" ? "Agy" : "Codex"}
                          </span>
                          <select
                            value={curId}
                            onChange={(e) => {
                              const nextVal = e.target.value || null;
                              const otherKey = agentKey === "antigravity" ? "codex" : "antigravity";
                              const otherId = room.agentIdentities?.[otherKey]?.id || null;
                              void onUpdateRoomIdentities({
                                [agentKey]: nextVal,
                                [otherKey]: otherId,
                              });
                            }}
                            className="h-7 w-full rounded-lg border border-[var(--border)] bg-[var(--bg-sidebar)] px-1.5 text-[11px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
                          >
                            <option value="">{curName && !curId ? curName : "默认无身份"}</option>
                            {options.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Minimalist Auto-Relay Switch */}
              <button
                type="button"
                role="switch"
                aria-checked={allowRelay}
                onClick={() => void onUpdateRoomConfig({ allowAgentMentions: !allowRelay })}
                className="flex w-full items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-2 text-left transition hover:border-[var(--border-strong)]"
              >
                <div className="min-w-0">
                  <div className="text-[12px] font-semibold text-[var(--ink)]">
                    允许互 @ 自动接力
                  </div>
                  <div className="mt-0.5 text-[10.5px] leading-snug text-[var(--muted)]">
                    {allowRelay
                      ? "对方正文 @ 队友时自动唤起接力；未 @ 则自然停下"
                      : "已锁定单端：对方回复绝不会自动唤醒另一方"}
                  </div>
                </div>
                <span
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                    allowRelay ? "bg-[var(--charcoal)]" : "bg-[var(--border-strong)]"
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform ${
                      allowRelay ? "translate-x-[18px]" : "translate-x-[3px]"
                    }`}
                  />
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Unified Model & Thinking Tier Popover */}
        {modelMenuOpen && (
          <ComposerModelPopover
            menuRef={modelMenuRef}
            room={room}
            peer={peer}
            modelCatalog={modelCatalog}
            modelTab={modelTab}
            onModelTabChange={setModelTab}
            curAgyModel={curAgyModel}
            curAgyEffort={curAgyEffort}
            curAgyMode={curAgyMode}
            curCdxModel={curCdxModel}
            curCdxEffort={curCdxEffort}
            curCdxMode={curCdxMode}
            codexEffortOptions={codexEffortOptions}
            shortEffort={shortEffort}
            onUpdateRoomConfig={onUpdateRoomConfig}
            peerConfig={peerConfig}
            onUpdatePeerConfig={onUpdatePeerConfig}
          />
        )}

        {/* Context Usage Breakdown Popover */}
        {usageMenuOpen && usageSummary && (
          <ComposerUsagePopover
            menuRef={usageMenuRef}
            room={room}
            peer={peer}
            usageSummary={usageSummary}
            compacting={compacting}
            isRunning={isRunning}
            onCompact={triggerCompact}
          />
        )}

        {/* Restrained Floating Composer Card */}
        <div className="rounded-[22px] border border-[var(--border)] bg-[var(--bg-sidebar)] px-4 pt-3.5 pb-2.5 transition focus-within:border-[var(--border-strong)]">
          {/* Attached Quotes */}
          {quotes.length > 0 && (
            <div className="mb-2.5 space-y-1.5">
              {quotes.map((q, idx) => (
                <div
                  key={q.id || idx}
                  className="flex items-start gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2"
                >
                  <Quote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-ink)]" />
                  <div className="min-w-0 flex-1">
                    {q.source && (
                      <div className="text-[11px] font-medium text-[var(--muted)]">{q.source}</div>
                    )}
                    <div className="line-clamp-2 text-[12px] leading-snug text-[var(--ink-2)]">
                      {q.text.replace(/\s+/g, " ")}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRemoveQuote(idx)}
                    title="移除引用"
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[var(--muted)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Attached Mentions & Images */}
          {(mentions.length > 0 || images.length > 0) && (
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              {mentions.map((id) => {
                const p = peers.find((x) => x.id === id);
                return (
                  <span
                    key={id}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-light)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--accent-ink)]"
                  >
                    @{p ? p.title.slice(0, 18) : id.slice(0, 12)}
                    <button
                      type="button"
                      onClick={() => setMentions((prev) => prev.filter((x) => x !== id))}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                );
              })}
              {images.map((img, idx) => (
                <div
                  key={idx}
                  className="relative h-12 w-12 overflow-hidden rounded-xl border border-[var(--border-strong)]"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={img.previewUrl} alt="attachment" className="h-full w-full object-cover" />
                  <button
                    type="button"
                    onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
                    className="absolute top-0.5 right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-black/70 text-white"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Live Voice Status / Error Strip */}
          {(voice.listening || voice.error) && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg-soft)] px-3 py-1.5 text-[11.5px]">
              {voice.listening ? (
                <span className="flex items-center gap-2 font-medium text-[var(--ink)]">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />
                  {voice.engine === "native-macos"
                    ? "macOS 原生语音识别中…（直接说话，再点麦克风结束）"
                    : "语音识别中…（直接说话，再点麦克风结束）"}
                </span>
              ) : (
                <span className="text-[var(--danger)]">{voice.error}</span>
              )}
              <button
                type="button"
                onClick={voice.listening ? voice.stop : voice.clearError}
                className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink)]"
              >
                {voice.listening ? "完成" : "关闭"}
              </button>
            </div>
          )}

          {/* Input Row */}
          <div className="relative flex items-start gap-2">
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => updateText(e.target.value)}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData?.files || []).filter((f) =>
                  f.type.startsWith("image/"),
                );
                if (files.length > 0) {
                  e.preventDefault();
                  handleFiles(files);
                }
              }}
              onKeyDown={(e) => {
                if (slashQuery !== null && slashCandidates.length > 0) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setSlashIndex((i) => (i + 1) % slashCandidates.length);
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setSlashIndex((i) => (i - 1 + slashCandidates.length) % slashCandidates.length);
                    return;
                  }
                  if (e.key === "Enter" || e.key === "Tab") {
                    e.preventDefault();
                    pickSlashCommand(slashCandidates[slashIndex].name);
                    return;
                  }
                  if (e.key === "Escape") {
                    setSlashQuery(null);
                    return;
                  }
                }
                if (mentionQuery !== null && mentionCandidates.length > 0) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setMentionIndex((i) => (i + 1) % mentionCandidates.length);
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
                    return;
                  }
                  if (e.key === "Enter" || e.key === "Tab") {
                    e.preventDefault();
                    pickMention(mentionCandidates[mentionIndex]);
                    return;
                  }
                  if (e.key === "Escape") {
                    setMentionQuery(null);
                    return;
                  }
                }
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              placeholder={
                isRunning
                  ? "输入排队追加，当前轮结束后自动注入…（⌘↵）"
                  : room
                    ? "输入消息，@Codex 或 @Gemini 点名回答，支持 / 指令，⌘↵ 发送"
                    : "输入指令，支持 / 斜杠指令、@ 引用对话、⌘V 贴图…（⌘↵）"
              }
              className="w-full resize-none bg-transparent text-[15px] leading-relaxed text-[var(--ink)] outline-none placeholder:text-[var(--muted)] md:text-[14px]"
            />
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              title={expanded ? "收起输入框" : "展开输入框"}
              className="mt-0.5 rounded-lg p-1 text-[var(--muted)] hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
            >
              {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>
          </div>

          {/* Minimal Action Bar (clean wrap on narrow 390px mobile, single row on desktop) */}
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 sm:flex-nowrap">
            <div className="flex min-w-0 items-center gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) handleFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="添加图片"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] transition hover:border-[var(--border-strong)]"
              >
                <Paperclip className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = text.endsWith("@") ? text : `${text}@`;
                  updateText(next);
                  textareaRef.current?.focus();
                }}
                title="引用其他对话上下文"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] transition hover:border-[var(--border-strong)]"
              >
                <AtSign className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setPhrasesOpen(true)}
                title="快捷短语（常用提示词模板）"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] transition hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
              >
                <Bookmark className="h-3.5 w-3.5" />
              </button>

              {room && (
                <button
                  type="button"
                  onClick={() => {
                    setModeMenuOpen((v) => !v);
                    setModelMenuOpen(false);
                    setUsageMenuOpen(false);
                  }}
                  title={
                    allowRelay
                      ? "点击切换默认发言方与互 @ 自动接力开关"
                      : "当前已锁定单端（禁止自动唤醒另一方），点击调整"
                  }
                  className="inline-flex h-8 min-w-0 max-w-[132px] items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--ink)] transition hover:border-[var(--border-strong)] sm:max-w-none sm:px-3 sm:text-[12px]"
                >
                  <AgentAvatar agent={activeSpeaker} size="xs" />
                  <span className="truncate whitespace-nowrap">{targetLabel}</span>
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                </button>
              )}

              {/* Unified Model & Tier Selector Pill */}
              <button
                type="button"
                onClick={() => {
                  setModelMenuOpen((v) => !v);
                  setModeMenuOpen(false);
                  setUsageMenuOpen(false);
                }}
                title="切换模型与思考档位"
                className="inline-flex h-8 min-w-0 max-w-[140px] items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--ink-2)] transition hover:border-[var(--border-strong)] hover:text-[var(--ink)] sm:max-w-[210px] sm:px-3 sm:text-[12px]"
              >
                {room && (roomTarget === "antigravity" || roomTarget === "codex") ? (
                  <AgentAvatar agent={roomTarget} size="xs" />
                ) : !room && peer ? (
                  <AgentAvatar agent={peer.client} size="xs" />
                ) : (
                  <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                )}
                <span className="truncate whitespace-nowrap">{modelPillLabel}</span>
                <ChevronDown className="h-3 w-3 shrink-0 text-[var(--muted)]" />
              </button>
            </div>

            <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:ml-0 sm:gap-2">
              {/* Restrained Context Window Usage Ring (single source of truth, works on mobile & desktop!) */}
              {usageSummary && (
                <button
                  type="button"
                  onClick={() => {
                    setUsageMenuOpen((v) => !v);
                    setModeMenuOpen(false);
                    setModelMenuOpen(false);
                  }}
                  title={`上下文占用 ${fmtTokens(usageSummary.used)} / ${fmtTokens(usageSummary.size)} (${usageSummary.pct}%)`}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium tabular-nums text-[var(--ink-2)] transition hover:border-[var(--border-strong)] hover:text-[var(--ink)] sm:px-2.5"
                >
                  <ContextRing used={usageSummary.used} size={usageSummary.size} />
                  <span className="hidden sm:inline">{fmtTokens(usageSummary.used)}</span>
                </button>
              )}
              {canContinue && (
                <button
                  type="button"
                  onClick={onContinueRoom}
                  title={
                    room?.needsContinue
                      ? "继续上次中断或未完成的轮次"
                      : `将上一条回复转交给 ${nextRelayTargetName} 继续接力`
                  }
                  aria-label={room?.needsContinue ? "继续未完成轮次" : `转交给 ${nextRelayTargetName} 接力`}
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition ${
                    room?.needsContinue
                      ? "border-[var(--charcoal)] bg-[var(--accent-soft)] text-[#161618] hover:opacity-90"
                      : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
                  }`}
                >
                  {room?.needsContinue ? (
                    <Play className="h-3.5 w-3.5 translate-x-[0.5px]" />
                  ) : (
                    <Forward className="h-3.5 w-3.5" />
                  )}
                </button>
              )}
              {isRunning && (
                <button
                  type="button"
                  onClick={onStopRoom}
                  title={room ? "暂停接力" : "停止当前回复"}
                  className="inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1 rounded-full bg-[var(--danger-soft)] px-3 text-[12px] font-semibold text-[var(--danger)]"
                >
                  <Square className="h-3 w-3 fill-current" />
                  {room ? "暂停" : "停止"}
                </button>
              )}
              <button
                type="button"
                onClick={voice.toggle}
                title={
                  voice.listening
                    ? "停止语音输入"
                    : voice.engine === "native-macos"
                      ? "语音输入（macOS 原生语音识别）"
                      : "语音输入（浏览器语音识别）"
                }
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition ${
                  voice.listening
                    ? "animate-pulse border-red-500/60 bg-red-500 text-white shadow-sm"
                    : "border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
                }`}
              >
                {voice.listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={handleSubmit}
                disabled={sending || (!text.trim() && images.length === 0 && quotes.length === 0)}
                title={isRunning ? "排队追加" : "发送"}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--charcoal)] text-[var(--charcoal-fg)] transition hover:opacity-85 disabled:opacity-35"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <PhrasesModal
        open={phrasesOpen}
        onClose={() => setPhrasesOpen(false)}
        initialDraft={text}
        onInsert={(snippet) => {
          const cur = text;
          const sep = cur && !/[\s\n]$/.test(cur) ? "\n" : "";
          updateText(`${cur}${sep}${snippet}`);
          requestAnimationFrame(() => textareaRef.current?.focus());
        }}
      />
    </div>
  );
}
