"use client";

import React from "react";
import { LayoutGrid, MessageSquare, QrCode, Settings } from "lucide-react";

export type AppViewMode = "chat" | "studio";

interface ActivityRailProps {
  mode: AppViewMode;
  connected: boolean;
  waitingCount?: number;
  onModeChange: (mode: AppViewMode) => void;
  onOpenRemote: () => void;
  onOpenSettings: () => void;
}

/**
 * Minimal 52px far-left desktop navigation rail (Dot / Linear style):
 * - Top: Chat vs Studio (Agent Identities & Team Presets)
 * - Bottom: Mobile QR Connect & Global Settings (frees vertical space in Sidebar)
 */
export function ActivityRail({
  mode,
  connected,
  waitingCount = 0,
  onModeChange,
  onOpenRemote,
  onOpenSettings,
}: ActivityRailProps) {
  return (
    <nav
      aria-label="主导航"
      className="hidden h-full w-[52px] shrink-0 flex-col items-center justify-between border-r border-[var(--border)] bg-[var(--bg-sidebar)] py-3.5 select-none md:flex"
    >
      {/* Top primary modes */}
      <div className="flex flex-col items-center gap-2">
        {!connected && (
          <span
            title="本地服务连接断开"
            className="mb-1 h-2 w-2 rounded-full bg-[var(--danger)]"
          />
        )}

        <button
          type="button"
          onClick={() => onModeChange("chat")}
          title="对话（畅聊室与原厂会话）"
          aria-label="对话"
          className={`relative flex h-9 w-9 items-center justify-center rounded-xl transition ${
            mode === "chat"
              ? "bg-[var(--charcoal)] text-[var(--charcoal-fg)] shadow-2xs"
              : "text-[var(--muted)] hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
          }`}
        >
          <MessageSquare className="h-[18px] w-[18px]" />
          {waitingCount > 0 && mode !== "chat" && (
            <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-amber-500" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onModeChange("studio")}
          title="工作台（Agent 预设身份与搭档组合）"
          aria-label="工作台"
          className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${
            mode === "studio"
              ? "bg-[var(--charcoal)] text-[var(--charcoal-fg)] shadow-2xs"
              : "text-[var(--muted)] hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
          }`}
        >
          <LayoutGrid className="h-[18px] w-[18px]" />
        </button>
      </div>

      {/* Bottom utility actions */}
      <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenRemote}
          title="手机扫码直连"
          aria-label="手机扫码直连"
          className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--muted)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
        >
          <QrCode className="h-[17px] w-[17px]" />
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title="全局设置"
          aria-label="全局设置"
          className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--muted)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
        >
          <Settings className="h-[17px] w-[17px]" />
        </button>
      </div>
    </nav>
  );
}
