"use client";

import React, { useState } from "react";
import { RefreshCw } from "lucide-react";
import type { AgentQuota, QuotaSnapshot } from "@/lib/types";
import { refreshQuota } from "@/lib/api";
import { AgentAvatar } from "./AgentAvatar";

interface QuotaStripProps {
  quota?: QuotaSnapshot | null;
  compact?: boolean;
  onRefreshed?: () => void;
  onToast?: (msg: string) => void;
}

function ringStrokeColor(q?: AgentQuota | null): string {
  if (!q?.available || q.fraction == null) return "var(--muted)";
  const pct = Math.round(q.fraction * 100);
  if (pct < 10) return "#ef4444";
  if (pct < 30) return "#f59e0b";
  return "#22c55e";
}

function MiniQuotaRing({ quota }: { quota?: AgentQuota | null }) {
  const r = 5.5;
  const c = 2 * Math.PI * r;
  const frac = quota?.available && quota.fraction != null ? Math.max(0.02, Math.min(1, quota.fraction)) : 0;
  const stroke = ringStrokeColor(quota);
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" className="shrink-0 -rotate-90">
      <circle
        cx="7"
        cy="7"
        r={r}
        fill="none"
        stroke="var(--border-strong)"
        strokeWidth="1.9"
      />
      {frac > 0 && (
        <circle
          cx="7"
          cy="7"
          r={r}
          fill="none"
          stroke={stroke}
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - frac)}
        />
      )}
    </svg>
  );
}

export function QuotaStrip({ quota, compact = false, onRefreshed, onToast }: QuotaStripProps) {
  const [busy, setBusy] = useState(false);

  const codex = quota?.codex;
  const agy = quota?.antigravity;

  const handleRefresh = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await refreshQuota();
      onRefreshed?.();
      onToast?.("已刷新 Codex 与 Agy 剩余额度");
    } catch {
      onToast?.("刷新额度失败");
    } finally {
      setBusy(false);
    }
  };

  const renderPill = (agent: "codex" | "antigravity", q?: AgentQuota | null) => {
    const label = agent === "codex" ? "Codex" : "Agy";
    const pctText = q?.available && q.percent != null ? `${q.percent}%` : "—";
    const low = q?.available && q.fraction != null && q.fraction < 0.3;
    return (
      <div
        title={`${label} · ${q?.summary || "等待额度数据"}`}
        className={`flex flex-1 min-w-0 items-center justify-between gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] ${
          compact ? "px-2 py-1.5" : "px-2.5 py-2"
        }`}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <AgentAvatar agent={agent} size="xs" />
          <span className="truncate text-[11.5px] font-medium text-[var(--ink-2)]">{label}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className="text-[11.5px] font-semibold tabular-nums"
            style={{ color: low ? ringStrokeColor(q) : "var(--ink)" }}
          >
            {pctText}
          </span>
          <MiniQuotaRing quota={q} />
        </div>
      </div>
    );
  };

  return (
    <div className="flex items-center gap-1.5">
      {renderPill("codex", codex)}
      {renderPill("antigravity", agy)}
      <button
        type="button"
        onClick={handleRefresh}
        disabled={busy}
        title="手动刷新剩余额度（0 token）"
        className={`flex shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--ink)] disabled:opacity-45 ${
          compact ? "h-[30px] w-[30px]" : "h-[34px] w-[34px]"
        }`}
      >
        <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
      </button>
    </div>
  );
}
