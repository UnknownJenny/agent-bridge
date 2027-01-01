"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CornerUpLeft,
  Loader2,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { BridgeRoom, ModelCatalog, QuoteItem } from "@/lib/types";
import {
  createFreshHandoffRoom,
  relTime,
  runRoomWatchdogAudit,
  updateRoomMemory,
} from "@/lib/api";
import { AgentAvatar } from "./AgentAvatar";
import { MarkdownView } from "./MarkdownView";

function parseRules(memory?: string): string[] {
  return String(memory || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
    .filter(Boolean);
}

const RULE_PRESETS = [
  "仅保存草稿，不要最终提交",
  "改动保持最小化，不要顺手重构无关代码",
  "不要自动 git push 或执行不可逆操作",
  "回复尽量简洁，先给结论再给细节",
];

/* -------------------------------------------------------------------------- */
/* 1. 重要要求（别忘了）设置弹窗                                                  */
/* -------------------------------------------------------------------------- */
export function PinnedRulesModal({
  open,
  room,
  onClose,
  onSaved,
  onToast,
}: {
  open: boolean;
  room: BridgeRoom | null;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  onToast?: (msg: string) => void;
}) {
  const [rules, setRules] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [mode, setMode] = useState<"on_change" | "every_turn">("on_change");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && room) {
      setRules(parseRules(room.memory));
      setMode(room.memoryMode === "every_turn" ? "every_turn" : "on_change");
      setInput("");
    }
  }, [open, room]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || !room) return null;

  const addRule = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setRules((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
    setInput("");
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const pending = input.trim();
      const finalRules = pending && !rules.includes(pending) ? [...rules, pending] : rules;
      const content = finalRules.map((r) => `- ${r}`).join("\n");
      await updateRoomMemory(room.id, content, room.memoryVersion ?? 0, mode);
      await onSaved();
      onToast?.(
        mode === "every_turn"
          ? `已保存 ${finalRules.length} 条重要要求（每轮自动提醒 AI）`
          : `已保存 ${finalRules.length} 条重要要求（改动或压缩后自动提醒 AI）`,
      );
      onClose();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[520px] rounded-3xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-[var(--ink)]" />
            <h3 className="text-[15px] font-bold text-[var(--ink)]">重要要求（别忘了）</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)] hover:opacity-80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Reminder Frequency */}
        <div className="space-y-1.5">
          <div className="text-[12px] font-medium text-[var(--muted)]">提醒 AI 的方式</div>
          <div className="grid grid-cols-2 gap-1.5 rounded-2xl bg-[var(--bg-soft)] p-1 text-[12px]">
            <button
              type="button"
              onClick={() => setMode("on_change")}
              className={`rounded-xl px-3 py-2 text-left transition ${
                mode === "on_change"
                  ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                  : "text-[var(--muted)] hover:text-[var(--ink)]"
              }`}
            >
              <div>改动时提醒（省 Token）</div>
              <div className="mt-0.5 text-[10.5px] font-normal opacity-75">
                修改要求或压缩后自动发一次
              </div>
            </button>
            <button
              type="button"
              onClick={() => setMode("every_turn")}
              className={`rounded-xl px-3 py-2 text-left transition ${
                mode === "every_turn"
                  ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                  : "text-[var(--muted)] hover:text-[var(--ink)]"
              }`}
            >
              <div>每轮都提醒（不忘）</div>
              <div className="mt-0.5 text-[10.5px] font-normal opacity-75">
                聊 30 轮也始终附在上下文最前
              </div>
            </button>
          </div>
        </div>

        {/* Rule List */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[12px] text-[var(--muted)]">
            <span>已添加的要求（{rules.length} 条）</span>
            {rules.length > 0 && (
              <button
                type="button"
                onClick={() => setRules([])}
                className="text-[11.5px] hover:text-[var(--danger)]"
              >
                全部清空
              </button>
            )}
          </div>

          {rules.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[var(--border)] px-4 py-4 text-center text-[12px] text-[var(--muted)]">
              还没有添加要求，在下面输入或点选常用示例即可
            </div>
          ) : (
            <ul className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
              {rules.map((r, i) => (
                <li
                  key={`${i}_${r.slice(0, 16)}`}
                  className="flex items-start justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-2 text-[12.5px] text-[var(--ink)]"
                >
                  <span className="min-w-0 flex-1 break-words">{r}</span>
                  <button
                    type="button"
                    onClick={() => setRules((prev) => prev.filter((_, idx) => idx !== i))}
                    className="shrink-0 rounded-md p-1 text-[var(--muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                    title="删除"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {/* Quick add input */}
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addRule(input);
                }
              }}
              placeholder="输入一条要求，按回车添加…"
              className="h-10 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 text-[13px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
            />
            <button
              type="button"
              onClick={() => addRule(input)}
              disabled={!input.trim()}
              className="inline-flex h-10 shrink-0 items-center gap-1 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)] disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              添加
            </button>
          </div>

          {/* Preset chips */}
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {RULE_PRESETS.filter((p) => !rules.includes(p)).map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => addRule(preset)}
                className="rounded-full border border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 py-1 text-[11px] text-[var(--ink-2)] transition hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
              >
                + {preset}
              </button>
            ))}
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-full px-4 text-[13px] text-[var(--muted)] hover:text-[var(--ink)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="h-9 rounded-full bg-[var(--charcoal)] px-5 text-[13px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-90 disabled:opacity-40"
          >
            {saving ? "保存中…" : "保存生效"}
          </button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. 让另一个 AI 帮忙复核弹窗                                                  */
/* -------------------------------------------------------------------------- */
export function RoomAuditModal({
  open,
  room,
  modelCatalog,
  onClose,
  onCompleted,
  onBringToMain,
  onToast,
}: {
  open: boolean;
  room: BridgeRoom | null;
  modelCatalog?: ModelCatalog;
  onClose: () => void;
  onCompleted: () => Promise<void> | void;
  onBringToMain?: (quote: QuoteItem) => void;
  onToast?: (msg: string) => void;
}) {
  const defaultAuditor = useMemo<"antigravity" | "codex">(() => {
    if (!room) return "codex";
    const last = [...(room.messages || [])]
      .reverse()
      .find((m) => (m.sender === "codex" || m.sender === "antigravity") && !m.streaming);
    return last?.sender === "codex" ? "antigravity" : "codex";
  }, [room]);

  const [auditor, setAuditor] = useState<"antigravity" | "codex">(defaultAuditor);
  const [model, setModel] = useState("");
  const [focus, setFocus] = useState("");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<BridgeRoom["lastAudit"]>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (open && room) {
      setAuditor(defaultAuditor);
      setModel("");
      setFocus("");
      setResult(room.lastAudit || null);
      setErr("");
    }
  }, [open, room?.id, defaultAuditor, room]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || !room) return null;

  const modelOptions =
    auditor === "codex"
      ? modelCatalog?.codex?.models || []
      : modelCatalog?.antigravity?.models || [];
  const ruleCount = parseRules(room.memory).length;

  const handleStart = async () => {
    if (running) return;
    setRunning(true);
    setErr("");
    try {
      const res = await runRoomWatchdogAudit(room.id, {
        auditor,
        focus: focus.trim() || undefined,
        model: model || undefined,
      });
      if (res.audit) {
        setResult(res.audit);
        await onCompleted();
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "复核失败");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex max-h-[86vh] w-full max-w-[560px] flex-col rounded-3xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[var(--ink)]" />
            <h3 className="text-[15px] font-bold text-[var(--ink)]">让另一个 AI 帮忙复核</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)] hover:opacity-80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto space-y-4 pr-0.5">
          <p className="text-[12px] leading-relaxed text-[var(--muted)]">
            开启一个**完全空白的只读视角**，自动带上：原始需求 + {ruleCount > 0 ? `${ruleCount} 条重要要求 + ` : ""}
            近期进度 + 当前工作区代码改动，只做查漏补缺，**不改文件、不污染原对话**。
          </p>

          {/* Choose auditor + optional model */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium text-[var(--muted)]">找谁来复核</div>
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--bg-soft)] p-1">
                {(
                  [
                    ["antigravity", "Antigravity"],
                    ["codex", "Codex"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setAuditor(key);
                      setModel("");
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[12px] transition ${
                      auditor === key
                        ? "bg-[var(--charcoal)] font-semibold text-[var(--charcoal-fg)]"
                        : "text-[var(--ink-2)] hover:text-[var(--ink)]"
                    }`}
                  >
                    <AgentAvatar agent={key} size="xs" />
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-[12px] font-medium text-[var(--muted)]">复核模型（可选）</div>
              <select
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="h-9 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 text-[12.5px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
              >
                <option value="">跟随当前房间默认模型</option>
                {modelOptions.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.name || m.value}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[var(--muted)]">本次重点想查什么（可选）</div>
            <textarea
              rows={2}
              value={focus}
              onChange={(e) => setFocus(e.target.value)}
              placeholder="例如：检查有没有漏掉边界条件、是否误改了不该动的文件、有没有违反重要要求…"
              className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--ink)] outline-none focus:border-[var(--ink)]"
            />
          </div>

          {err && (
            <div className="rounded-xl bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger)]">
              {err}
            </div>
          )}

          {/* Result card */}
          {result && (
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-sidebar)] p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold ${
                      result.verdict === "PASS"
                        ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                        : result.verdict === "BLOCK"
                          ? "bg-[var(--danger-soft)] text-[var(--danger)]"
                          : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                    }`}
                  >
                    {result.verdict === "PASS" ? (
                      <ShieldCheck className="h-3.5 w-3.5" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5" />
                    )}
                    {result.verdict === "PASS"
                      ? "没问题"
                      : result.verdict === "BLOCK"
                        ? "发现关键问题"
                        : "发现潜在偏离"}
                  </span>
                  <span className="font-medium text-[var(--ink)]">
                    {result.auditor === "codex" ? "Codex" : "Antigravity"} 复核结论
                  </span>
                </div>
                <span className="text-[11px] text-[var(--muted)]">
                  第 {result.turnCount || 0} 轮 · {relTime(result.createdAtMs)}
                </span>
              </div>
              <div className="text-[12.5px] leading-relaxed text-[var(--ink-2)]">
                <MarkdownView text={result.summary} />
              </div>
              {onBringToMain && (
                <div className="flex justify-end border-t border-[var(--border)] pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      onBringToMain({
                        id: `audit_${Date.now()}`,
                        text: result.summary.slice(0, 1500),
                        source: `${result.auditor === "codex" ? "Codex" : "Antigravity"} 复核意见`,
                        sender: result.auditor,
                      });
                      onToast?.("已将复核意见带回主输入框，直接发给执行方修正即可");
                      onClose();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)]"
                  >
                    <CornerUpLeft className="h-3.5 w-3.5" />
                    把复核意见带回主对话
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-full px-4 text-[13px] text-[var(--muted)] hover:text-[var(--ink)]"
          >
            关闭
          </button>
          <button
            type="button"
            disabled={running || room.status === "running"}
            onClick={() => void handleStart()}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[var(--charcoal)] px-5 text-[13px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-90 disabled:opacity-40"
          >
            {running && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{running ? "正在复核中…" : result ? "重新复核" : "开始只读复核"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. 带进度开新对话设置弹窗                                                    */
/* -------------------------------------------------------------------------- */
export function FreshHandoffModal({
  open,
  room,
  onClose,
  onCreated,
  onToast,
}: {
  open: boolean;
  room: BridgeRoom | null;
  onClose: () => void;
  onCreated: (newRoomId: string) => Promise<void> | void;
  onToast?: (msg: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [firstSpeaker, setFirstSpeaker] = useState<"antigravity" | "codex">("antigravity");
  const [includeMemory, setIncludeMemory] = useState(true);
  const [includePlan, setIncludePlan] = useState(true);
  const [allowRelay, setAllowRelay] = useState(true);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (open && room) {
      const base = String(room.title || "对话").replace(/\s*·\s*续\d*$/, "");
      setTitle(`${base} · 续`);
      setFirstSpeaker(room.firstSpeaker === "codex" ? "codex" : "antigravity");
      setIncludeMemory(Boolean(room.memory?.trim()));
      setIncludePlan(Boolean(room.plan?.items?.length));
      setAllowRelay(room.allowAgentMentions !== false);
      setNote("");
      setErr("");
    }
  }, [open, room]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || !room) return null;

  const ruleCount = parseRules(room.memory).length;
  const planCount = room.plan?.items?.length || 0;

  const handleCreate = async () => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await createFreshHandoffRoom(room.id, {
        title: title.trim() || undefined,
        firstSpeaker,
        allowAgentMentions: allowRelay,
        includeMemory,
        includePlan,
        note: note.trim() || undefined,
      });
      if (res.room?.id) {
        onToast?.(
          `已创建新对话「${res.room.title}」（已打包 ${((res.byteLength || 0) / 1024).toFixed(1)} KB 进度，旧对话保留不动）`,
        );
        await onCreated(res.room.id);
        onClose();
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "创建新对话失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[520px] rounded-3xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--ink)]" />
            <h3 className="text-[15px] font-bold text-[var(--ink)]">带进度开新对话</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)] hover:opacity-80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-[12px] leading-relaxed text-[var(--muted)]">
          当前对话已聊 {room.turnCount || 0} 轮。系统会把首轮需求与近期进展浓缩为 ≤16 KB 的清爽交接包，新建一个干净对话继续，**原对话完整保留不动**。
        </p>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[var(--muted)]">新对话名称</div>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 text-[13px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
            />
          </div>

          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[var(--muted)]">新对话默认发言方</div>
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--bg-soft)] p-1">
              {(
                [
                  ["antigravity", "Antigravity"],
                  ["codex", "Codex"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFirstSpeaker(key)}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[12px] transition ${
                    firstSpeaker === key
                      ? "bg-[var(--charcoal)] font-semibold text-[var(--charcoal-fg)]"
                      : "text-[var(--ink-2)] hover:text-[var(--ink)]"
                  }`}
                >
                  <AgentAvatar agent={key} size="xs" />
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2 rounded-2xl border border-[var(--border)] bg-[var(--bg-sidebar)] p-3 text-[12.5px]">
            <label className="flex cursor-pointer items-center justify-between gap-2">
              <span className="text-[var(--ink)]">
                继承「重要要求」
                <span className="ml-1 text-[11px] text-[var(--muted)]">
                  {ruleCount > 0 ? `(${ruleCount} 条)` : "(当前未设置)"}
                </span>
              </span>
              <input
                type="checkbox"
                checked={includeMemory}
                disabled={ruleCount === 0}
                onChange={(e) => setIncludeMemory(e.target.checked)}
                className="h-4 w-4 accent-[var(--charcoal)]"
              />
            </label>
            {planCount > 0 && (
              <label className="flex cursor-pointer items-center justify-between gap-2">
                <span className="text-[var(--ink)]">
                  继承当前步骤进度
                  <span className="ml-1 text-[11px] text-[var(--muted)]">({planCount} 项)</span>
                </span>
                <input
                  type="checkbox"
                  checked={includePlan}
                  onChange={(e) => setIncludePlan(e.target.checked)}
                  className="h-4 w-4 accent-[var(--charcoal)]"
                />
              </label>
            )}
            <label className="flex cursor-pointer items-center justify-between gap-2">
              <span className="text-[var(--ink)]">允许互 @ 自动接力</span>
              <input
                type="checkbox"
                checked={allowRelay}
                onChange={(e) => setAllowRelay(e.target.checked)}
                className="h-4 w-4 accent-[var(--charcoal)]"
              />
            </label>
          </div>

          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[var(--muted)]">给新对话的补充说明（可选）</div>
            <textarea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例如：前面后端已验收通过，接下来只调整前端交互细节…"
              className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--ink)] outline-none focus:border-[var(--ink)]"
            />
          </div>
        </div>

        {err && (
          <div className="rounded-xl bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger)]">
            {err}
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-full px-4 text-[13px] text-[var(--muted)] hover:text-[var(--ink)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy || room.status === "running"}
            onClick={() => void handleCreate()}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[var(--charcoal)] px-5 text-[13px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-90 disabled:opacity-40"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{busy ? "正在创建…" : "创建并切换过去"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
