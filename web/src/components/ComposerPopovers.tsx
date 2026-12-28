"use client";

import React, { useState } from "react";
import { Copy, Shrink } from "lucide-react";
import type {
  AgentUsage,
  BridgePeer,
  BridgeRoom,
  ModelCatalog,
  PeerUsage,
  RoomTarget,
} from "@/lib/types";
import { fmtTokens, formatModelLabel } from "@/lib/api";
import { AgentAvatar } from "./AgentAvatar";
import { Combobox } from "./ui/Combobox";

export interface UsageSummaryData {
  used: number;
  size: number;
  pct: number;
  agy?: AgentUsage;
  codex?: AgentUsage;
  peerUsage?: PeerUsage;
}

interface ComposerModelPopoverProps {
  menuRef: React.RefObject<HTMLDivElement | null>;
  room: BridgeRoom | null;
  peer: BridgePeer | null;
  modelCatalog?: ModelCatalog;
  modelTab: "antigravity" | "codex";
  onModelTabChange: (tab: "antigravity" | "codex") => void;
  curAgyModel: string;
  curAgyEffort: string;
  curAgyMode: string;
  curCdxModel: string;
  curCdxEffort: string;
  curCdxMode: string;
  codexEffortOptions: { value: string; name: string }[];
  shortEffort: (e?: string) => string;
  onUpdateRoomConfig: (patch: {
    agyModel?: string;
    agyEffort?: string;
    agyMode?: string;
    codexModel?: string;
    codexEffort?: string;
    codexMode?: string;
  }) => Promise<void>;
  peerConfig?: { model?: string; effort?: string; mode?: string };
  onUpdatePeerConfig?: (patch: { model?: string; effort?: string; mode?: string }) => void;
}

export function ComposerModelPopover({
  menuRef,
  room,
  peer,
  modelCatalog,
  modelTab,
  onModelTabChange,
  curAgyModel,
  curAgyEffort,
  curAgyMode,
  curCdxModel,
  curCdxEffort,
  curCdxMode,
  codexEffortOptions,
  shortEffort,
  onUpdateRoomConfig,
  peerConfig,
  onUpdatePeerConfig,
}: ComposerModelPopoverProps) {
  const agyCat = modelCatalog?.antigravity;
  const cdxCat = modelCatalog?.codex;

  return (
    <div
      ref={menuRef}
      className="absolute bottom-full left-0 z-30 mb-2 w-[330px] max-w-[calc(100vw-32px)] rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 shadow-xl space-y-3.5"
    >
      {room ? (
        <>
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--bg-soft)] p-1">
            {(
              [
                ["antigravity", "Antigravity"],
                ["codex", "Codex"],
              ] as ["antigravity" | "codex", string][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => onModelTabChange(id)}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[12px] transition ${
                  modelTab === id
                    ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                    : "text-[var(--muted)] hover:text-[var(--ink)]"
                }`}
              >
                <AgentAvatar agent={id} size="xs" />
                {label}
              </button>
            ))}
          </div>

          {modelTab === "antigravity" ? (
            <div className="space-y-3">
              <div className="space-y-1">
                <div className="text-[11px] font-bold text-[var(--muted)]">模型</div>
                <Combobox
                  value={curAgyModel}
                  onChange={(v) => onUpdateRoomConfig({ agyModel: v })}
                  direction="up"
                  options={(agyCat?.models || []).map((m) => ({
                    value: m.value,
                    label: m.name,
                    description: m.contextWindow ? `${fmtTokens(m.contextWindow)} 上下文` : undefined,
                  }))}
                  searchPlaceholder="搜索 Antigravity 模型…"
                />
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-[var(--muted)]">思考档位</div>
                <div className="grid grid-cols-4 gap-1 rounded-xl bg-[var(--bg-soft)] p-1">
                  {(agyCat?.efforts || []).map((e) => (
                    <button
                      key={e.value}
                      type="button"
                      onClick={() => onUpdateRoomConfig({ agyEffort: e.value })}
                      className={`rounded-lg py-1.5 text-[11.5px] transition ${
                        curAgyEffort === e.value
                          ? "bg-[var(--charcoal)] font-semibold text-[var(--charcoal-fg)]"
                          : "text-[var(--ink-2)] hover:text-[var(--ink)]"
                      }`}
                    >
                      {e.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-[var(--muted)]">执行模式</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {(agyCat?.modes || []).map((m) => (
                    <button
                      key={m.value}
                      type="button"
                      title={m.description}
                      onClick={() => onUpdateRoomConfig({ agyMode: m.value })}
                      className={`rounded-xl border px-2.5 py-1.5 text-left transition ${
                        curAgyMode === m.value
                          ? "border-[var(--ink)] bg-[var(--bg-soft)] text-[var(--ink)]"
                          : "border-[var(--border)] text-[var(--ink-2)] hover:border-[var(--border-strong)]"
                      }`}
                    >
                      <div className="text-[12px] font-semibold">{m.name}</div>
                      {m.description && (
                        <div className="truncate text-[10.5px] text-[var(--muted)]">
                          {m.description}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1">
                <div className="text-[11px] font-bold text-[var(--muted)]">模型</div>
                <Combobox
                  value={curCdxModel}
                  onChange={(v) => {
                    const targetM = cdxCat?.models.find((m) => m.value === v);
                    const patch: { codexModel: string; codexEffort?: string } = { codexModel: v };
                    if (targetM?.efforts?.length && !targetM.efforts.includes(curCdxEffort)) {
                      patch.codexEffort = targetM.efforts.includes("medium")
                        ? "medium"
                        : targetM.efforts[0];
                    }
                    onUpdateRoomConfig(patch);
                  }}
                  direction="up"
                  options={(cdxCat?.models || []).map((m) => ({
                    value: m.value,
                    label: m.name,
                    description: m.contextWindow ? `${fmtTokens(m.contextWindow)} 上下文` : undefined,
                  }))}
                  searchPlaceholder="搜索 Codex 模型…"
                />
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-[var(--muted)]">推理档位</div>
                <div
                  className={`grid gap-1 rounded-xl bg-[var(--bg-soft)] p-1 ${
                    codexEffortOptions.length <= 4 ? "grid-cols-4" : "grid-cols-3"
                  }`}
                >
                  {codexEffortOptions.map((e) => (
                    <button
                      key={e.value}
                      type="button"
                      onClick={() => onUpdateRoomConfig({ codexEffort: e.value })}
                      className={`rounded-lg py-1.5 text-[11.5px] transition ${
                        curCdxEffort === e.value
                          ? "bg-[var(--charcoal)] font-semibold text-[var(--charcoal-fg)]"
                          : "text-[var(--ink-2)] hover:text-[var(--ink)]"
                      }`}
                    >
                      {e.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-[var(--muted)]">执行模式</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {(cdxCat?.modes || []).map((m) => (
                    <button
                      key={m.value}
                      type="button"
                      title={m.description}
                      onClick={() => onUpdateRoomConfig({ codexMode: m.value })}
                      className={`rounded-xl border px-2.5 py-1.5 text-left transition ${
                        curCdxMode === m.value
                          ? "border-[var(--ink)] bg-[var(--bg-soft)] text-[var(--ink)]"
                          : "border-[var(--border)] text-[var(--ink-2)] hover:border-[var(--border-strong)]"
                      }`}
                    >
                      <div className="text-[12px] font-semibold">{m.name}</div>
                      {m.description && (
                        <div className="truncate text-[10.5px] text-[var(--muted)]">
                          {m.description}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </>
      ) : peer ? (
        <div className="space-y-3 text-[12px]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-[var(--ink)]">
              <AgentAvatar agent={peer.client} size="xs" />
              <span>{peer.client === "codex" ? "Codex 本会话配置" : "Antigravity 本会话配置"}</span>
            </div>
            <span className="text-[10.5px] text-[var(--muted)]">按对话自动记忆</span>
          </div>

          {(() => {
            const isCdx = peer.client === "codex";
            const cat = isCdx ? cdxCat : agyCat;
            const curModel =
              peerConfig?.model || peer.model || cat?.defaultModel || (isCdx ? "gpt-6.1-sol" : "gemini-4-neon");
            const curEffort =
              peerConfig?.effort || peer.reasoningEffort || cat?.defaultEffort || (isCdx ? "medium" : "high");
            const curMode = peerConfig?.mode || cat?.defaultMode || (isCdx ? "danger-full-access" : "default");
            const cdxModelMeta = cdxCat?.models.find((m) => m.value === curModel);
            const efforts = isCdx
              ? (cdxModelMeta?.efforts?.length ? cdxModelMeta.efforts : ["low", "medium", "high", "xhigh"]).map((v) => ({
                  value: v,
                  name: cdxCat?.efforts.find((e) => e.value === v)?.name || shortEffort(v),
                }))
              : agyCat?.efforts || [
                  { value: "low", name: "Low" },
                  { value: "medium", name: "Medium" },
                  { value: "high", name: "High" },
                  { value: "xhigh", name: "Extra" },
                ];
            return (
              <>
                <div className="space-y-1">
                  <div className="text-[11px] font-bold text-[var(--muted)]">模型</div>
                  <Combobox
                    value={curModel}
                    onChange={(v) => onUpdatePeerConfig?.({ model: v })}
                    direction="up"
                    options={(cat?.models || []).map((m) => ({
                      value: m.value,
                      label: m.name,
                      description: m.contextWindow ? `${fmtTokens(m.contextWindow)} 上下文` : undefined,
                    }))}
                    searchPlaceholder={isCdx ? "搜索 Codex 模型…" : "搜索 Antigravity 模型…"}
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-bold text-[var(--muted)]">思考档位</div>
                  <div className="grid grid-cols-4 gap-1 rounded-xl bg-[var(--bg-soft)] p-1">
                    {efforts.map((ef) => (
                      <button
                        key={ef.value}
                        type="button"
                        onClick={() => onUpdatePeerConfig?.({ effort: ef.value })}
                        className={`rounded-lg py-1.5 text-[11.5px] transition ${
                          curEffort === ef.value
                            ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                            : "text-[var(--muted)] hover:text-[var(--ink)]"
                        }`}
                      >
                        {shortEffort(ef.value) || ef.name}
                      </button>
                    ))}
                  </div>
                </div>

                {cat?.modes && cat.modes.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-bold text-[var(--muted)]">执行模式</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {cat.modes.map((m) => (
                        <button
                          key={m.value}
                          type="button"
                          title={m.description}
                          onClick={() => onUpdatePeerConfig?.({ mode: m.value })}
                          className={`rounded-xl border px-2.5 py-1.5 text-left transition ${
                            curMode === m.value
                              ? "border-[var(--ink)] bg-[var(--bg-soft)] text-[var(--ink)]"
                              : "border-[var(--border)] text-[var(--ink-2)] hover:border-[var(--border-strong)]"
                          }`}
                        >
                          <div className="text-[12px] font-semibold">{m.name}</div>
                          {m.description && (
                            <div className="truncate text-[10.5px] text-[var(--muted)]">
                              {m.description}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </div>
      ) : null}
    </div>
  );
}

interface ComposerUsagePopoverProps {
  menuRef: React.RefObject<HTMLDivElement | null>;
  room: BridgeRoom | null;
  peer: BridgePeer | null;
  usageSummary: UsageSummaryData;
  compacting: boolean;
  isRunning: boolean;
  onCompact: (target?: RoomTarget) => void;
}

export function ComposerUsagePopover({
  menuRef,
  room,
  peer,
  usageSummary,
  compacting,
  isRunning,
  onCompact,
}: ComposerUsagePopoverProps) {
  const [copiedCompact, setCopiedCompact] = useState(false);

  return (
    <div
      ref={menuRef}
      className="absolute right-0 bottom-full z-30 mb-2 w-72 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 shadow-xl space-y-2.5 text-[12px]"
    >
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
          上下文窗口占用
        </span>
        <span className="font-semibold tabular-nums text-[var(--ink)]">{usageSummary.pct}%</span>
      </div>

      {room ? (
        <div className="space-y-2">
          {usageSummary.agy && (
            <div className="rounded-xl bg-[var(--bg-sidebar)] p-2.5 space-y-1">
              <div className="flex items-center justify-between font-medium text-[var(--ink)]">
                <span className="inline-flex items-center gap-1.5">
                  <AgentAvatar agent="antigravity" size="xs" />
                  Antigravity
                </span>
                <span className="tabular-nums">
                  {fmtTokens(usageSummary.agy.used)} / {fmtTokens(usageSummary.agy.size || 1048576)}
                </span>
              </div>
              <div className="flex flex-wrap gap-x-2.5 text-[11px] text-[var(--muted)]">
                <span>输入 {fmtTokens(usageSummary.agy.inputTokens)}</span>
                {usageSummary.agy.cachedReadTokens ? (
                  <span>缓存 {fmtTokens(usageSummary.agy.cachedReadTokens)}</span>
                ) : null}
                {usageSummary.agy.thoughtTokens ? (
                  <span>思考 {fmtTokens(usageSummary.agy.thoughtTokens)}</span>
                ) : null}
                <span>输出 {fmtTokens(usageSummary.agy.outputTokens)}</span>
              </div>
            </div>
          )}
          {usageSummary.codex && (
            <div className="rounded-xl bg-[var(--bg-sidebar)] p-2.5 space-y-1">
              <div className="flex items-center justify-between font-medium text-[var(--ink)]">
                <span className="inline-flex items-center gap-1.5">
                  <AgentAvatar agent="codex" size="xs" />
                  Codex
                </span>
                <span className="tabular-nums">
                  {fmtTokens(usageSummary.codex.used)} /{" "}
                  {fmtTokens(usageSummary.codex.size || 500000)}
                </span>
              </div>
              <div className="flex flex-wrap gap-x-2.5 text-[11px] text-[var(--muted)]">
                <span>输入 {fmtTokens(usageSummary.codex.inputTokens)}</span>
                {usageSummary.codex.cachedReadTokens ? (
                  <span>缓存 {fmtTokens(usageSummary.codex.cachedReadTokens)}</span>
                ) : null}
                <span>输出 {fmtTokens(usageSummary.codex.outputTokens)}</span>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl bg-[var(--bg-sidebar)] p-2.5 space-y-1">
          <div className="flex items-center justify-between font-medium text-[var(--ink)]">
            <span>{peer?.client === "antigravity" ? "Antigravity" : "Codex"}</span>
            <span className="tabular-nums">
              {fmtTokens(usageSummary.used)} / {fmtTokens(usageSummary.size)}
            </span>
          </div>
          {usageSummary.peerUsage && (
            <div className="flex flex-wrap gap-x-2.5 text-[11px] text-[var(--muted)]">
              {usageSummary.peerUsage.inputTokens ? (
                <span>输入 {fmtTokens(usageSummary.peerUsage.inputTokens)}</span>
              ) : null}
              {usageSummary.peerUsage.cacheReadTokens ? (
                <span>缓存 {fmtTokens(usageSummary.peerUsage.cacheReadTokens)}</span>
              ) : null}
              {usageSummary.peerUsage.outputTokens ? (
                <span>输出 {fmtTokens(usageSummary.peerUsage.outputTokens)}</span>
              ) : null}
              {usageSummary.peerUsage.totalTokens ? (
                <span>累计 {fmtTokens(usageSummary.peerUsage.totalTokens)}</span>
              ) : null}
            </div>
          )}
        </div>
      )}

      {/* Native /compact Context Compaction Actions */}
      <div className="border-t border-[var(--border)] pt-2.5 space-y-1.5">
        {room ? (
          <>
            <button
              type="button"
              disabled={compacting || isRunning || (!room.agySessionId && !room.codexThreadId)}
              onClick={() =>
                onCompact(
                  room.agySessionId && room.codexThreadId
                    ? "both"
                    : room.agySessionId
                      ? "antigravity"
                      : "codex",
                )
              }
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--charcoal)] px-3 py-2 text-[12px] font-medium text-[var(--charcoal-fg)] transition hover:opacity-90 disabled:opacity-40"
            >
              <Shrink className="h-3.5 w-3.5" />
              <span>
                {compacting
                  ? "正在压缩上下文…"
                  : room.agySessionId && room.codexThreadId
                    ? "双端同时压缩 (/compact)"
                    : "立即压缩上下文 (/compact)"}
              </span>
            </button>
            {room.agySessionId && room.codexThreadId && (
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={compacting || isRunning}
                  onClick={() => onCompact("antigravity")}
                  className="rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--ink-2)] transition hover:border-[var(--border-strong)] hover:text-[var(--ink)] disabled:opacity-40"
                >
                  仅压缩 Agy
                </button>
                <button
                  type="button"
                  disabled={compacting || isRunning}
                  onClick={() => onCompact("codex")}
                  className="rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--ink-2)] transition hover:border-[var(--border-strong)] hover:text-[var(--ink)] disabled:opacity-40"
                >
                  仅压缩 Codex
                </button>
              </div>
            )}
          </>
        ) : peer?.client === "codex" || (peer?.client === "antigravity" && peer?.nativeInjectable !== false) ? (
          <button
            type="button"
            disabled={compacting || isRunning}
            onClick={() => onCompact(peer.client === "codex" ? "codex" : "antigravity")}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--charcoal)] px-3 py-2 text-[12px] font-medium text-[var(--charcoal-fg)] transition hover:opacity-90 disabled:opacity-40"
          >
            <Shrink className="h-3.5 w-3.5" />
            <span>{compacting ? "正在压缩上下文…" : "立即压缩上下文 (/compact)"}</span>
          </button>
        ) : (
          <div className="space-y-1.5">
            <p className="text-[11px] leading-relaxed text-[var(--muted)]">
              原生 Antigravity 会话接近上限会自动压缩；手动压缩请在原厂 App 中输入{" "}
              <code className="font-mono text-[var(--ink-2)]">/compact</code>。
            </p>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText("/compact").catch(() => {});
                setCopiedCompact(true);
                setTimeout(() => setCopiedCompact(false), 1500);
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--ink-2)] transition hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
            >
              <Copy className="h-3 w-3" />
              <span>{copiedCompact ? "已复制 /compact" : "复制 /compact"}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
