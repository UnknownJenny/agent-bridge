"use client";

import React, { useEffect, useState } from "react";
import {
  Download,
  FolderKanban,
  Minus,
  Moon,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Stethoscope,
  Sun,
  Terminal,
  X,
} from "lucide-react";
import type {
  AgyRuntimeInfo,
  BridgeMode,
  DoctorReport,
} from "@/lib/types";
import { fetchDoctor, refreshAgyRuntime, updateAgyCli } from "@/lib/api";
import { Switch } from "./ui/Switch";

type SettingsTab = "general" | "collab" | "runtime";

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  theme: "light" | "dark";
  uiStyle: "bridge" | "codex";
  fontSize: number;
  mdPreview: boolean;
  hudDisplayMode: "notch" | "floating" | "menubar";
  defaultWorkspaceDir: string;
  globalRequireApproval: boolean;
  modes: BridgeMode[];
  activeModeId: string;
  hiddenProjectCount: number;
  agyRuntime?: AgyRuntimeInfo | null;
  onToggleTheme: (next: "light" | "dark") => void;
  onChangeUiStyle: (next: "bridge" | "codex") => void;
  onChangeFontSize: (next: number) => void;
  onToggleMdPreview: () => void;
  onChangeHudDisplayMode: (mode: "notch" | "floating" | "menubar") => void;
  onChangeDefaultWorkspaceDir: (dir: string) => Promise<void>;
  onToggleGlobalApproval: (v: boolean) => void;
  onChangeMode: (modeId: string) => void;
  onOpenHiddenProjects: () => void;
  onRefreshState: () => void;
  onToast: (msg: string) => void;
}

export function SettingsModal({
  open,
  onClose,
  theme,
  uiStyle,
  fontSize,
  mdPreview,
  hudDisplayMode,
  defaultWorkspaceDir,
  globalRequireApproval,
  modes,
  activeModeId,
  hiddenProjectCount,
  agyRuntime,
  onToggleTheme,
  onChangeUiStyle,
  onChangeFontSize,
  onToggleMdPreview,
  onChangeHudDisplayMode,
  onChangeDefaultWorkspaceDir,
  onToggleGlobalApproval,
  onChangeMode,
  onOpenHiddenProjects,
  onRefreshState,
  onToast,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>("general");
  const [workspaceInput, setWorkspaceInput] = useState(defaultWorkspaceDir);
  const [savingWorkspace, setSavingWorkspace] = useState(false);
  const [agyBusy, setAgyBusy] = useState<"probe" | "update" | null>(null);

  useEffect(() => {
    if (open) setWorkspaceInput(defaultWorkspaceDir);
  }, [open, defaultWorkspaceDir]);
  const [agyNote, setAgyNote] = useState<string | null>(null);
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [doctorLoading, setDoctorLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const tabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: "general", label: "通用与外观", icon: <SlidersHorizontal className="h-3.5 w-3.5" /> },
    { id: "collab", label: "协作与审批", icon: <ShieldCheck className="h-3.5 w-3.5" /> },
    { id: "runtime", label: "CLI 与诊断", icon: <Terminal className="h-3.5 w-3.5" /> },
  ];

  const runDoctorCheck = async () => {
    setDoctorLoading(true);
    try {
      setDoctor(await fetchDoctor());
    } catch (e) {
      onToast(e instanceof Error ? e.message : "自检失败");
    } finally {
      setDoctorLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[84vh] w-full max-w-[620px] flex-col overflow-hidden rounded-3xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
          <div className="text-[15px] font-bold text-[var(--ink)]">设置</div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body: Left Nav on Desktop, Segmented Bar on Mobile */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <nav className="flex shrink-0 gap-1 border-b border-[var(--border)] bg-[var(--bg-sidebar)] p-2.5 md:w-[168px] md:flex-col md:border-r md:border-b-0 md:p-3">
            {tabs.map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`flex flex-1 items-center justify-center gap-2 rounded-xl px-3 py-2 text-[12.5px] font-medium transition md:flex-none md:justify-start ${
                    active
                      ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                      : "text-[var(--ink-2)] hover:bg-[var(--bg-soft)]/70 hover:text-[var(--ink)]"
                  }`}
                >
                  {t.icon}
                  <span className="truncate">{t.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex-1 overflow-y-auto p-5 space-y-5">
            {tab === "general" && (
              <>
                {/* Theme */}
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13.5px] font-medium text-[var(--ink)]">外观主题</div>
                    <div className="text-[11.5px] text-[var(--muted)]">切换工作台浅色或深色界面</div>
                  </div>
                  <div className="inline-flex rounded-xl bg-[var(--bg-soft)] p-1">
                    {(
                      [
                        ["light", "浅色", <Sun key="s" className="h-3.5 w-3.5" />],
                        ["dark", "深色", <Moon key="m" className="h-3.5 w-3.5" />],
                      ] as const
                    ).map(([val, label, icon]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => onToggleTheme(val)}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-[12px] font-medium transition ${
                          theme === val
                            ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)]"
                        }`}
                      >
                        {icon}
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="h-px bg-[var(--border)]" />

                {/* UI Layout Style (Default Cards vs Codex Native) */}
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13.5px] font-medium text-[var(--ink)]">界面风格</div>
                    <div className="text-[11.5px] text-[var(--muted)]">
                      仅切换视觉排布（卡片流 vs 无框平铺流 + 紧凑侧边栏），所有功能完全一致
                    </div>
                  </div>
                  <div className="inline-flex shrink-0 rounded-xl bg-[var(--bg-soft)] p-1">
                    {(
                      [
                        ["bridge", "默认卡片"],
                        ["codex", "Codex 原厂"],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => onChangeUiStyle(val)}
                        className={`rounded-lg px-3 py-1 text-[12px] font-medium transition ${
                          uiStyle === val
                            ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="h-px bg-[var(--border)]" />

                {/* Font Size */}
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13.5px] font-medium text-[var(--ink)]">对话正文字号</div>
                    <div className="text-[11.5px] text-[var(--muted)]">调整消息阅读舒适度（12–20px）</div>
                  </div>
                  <div className="flex items-center gap-1.5 rounded-full bg-[var(--bg-soft)] p-1">
                    <button
                      type="button"
                      onClick={() => onChangeFontSize(Math.max(12, fontSize - 1))}
                      className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--ink)] hover:opacity-80"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="min-w-[38px] text-center text-[12px] font-semibold tabular-nums text-[var(--ink)]">
                      {fontSize}
                    </span>
                    <button
                      type="button"
                      onClick={() => onChangeFontSize(Math.min(20, fontSize + 1))}
                      className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--ink)] hover:opacity-80"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="h-px bg-[var(--border)]" />

                {/* Markdown Preview */}
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13.5px] font-medium text-[var(--ink)]">Markdown 渲染</div>
                    <div className="text-[11.5px] text-[var(--muted)]">关闭后以纯文本源码显示消息</div>
                  </div>
                  <Switch
                    checked={mdPreview}
                    onChange={() => onToggleMdPreview()}
                    ariaLabel="切换 Markdown 渲染"
                  />
                </div>

                <div className="h-px bg-[var(--border)]" />

                {/* macOS Desktop HUD Display Mode */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-[13.5px] font-medium text-[var(--ink)]">macOS 桌面悬浮条</div>
                      <div className="text-[11.5px] text-[var(--muted)]">
                        自由切换位置，避免与其他刘海组件重叠
                      </div>
                    </div>
                    <span className="rounded-md bg-[var(--bg-soft)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--muted)]">
                      唤起 ⌥⇧B
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--bg-soft)] p-1">
                    {(
                      [
                        ["notch", "刘海双胶囊"],
                        ["floating", "悬浮球"],
                        ["menubar", "仅菜单栏"],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => onChangeHudDisplayMode(val)}
                        className={`rounded-lg py-2 text-[12px] transition ${
                          hudDisplayMode === val
                            ? "bg-[var(--charcoal)] font-semibold text-[var(--charcoal-fg)]"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="h-px bg-[var(--border)]" />

                {/* Default Workspace Directory */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[13.5px] font-medium text-[var(--ink)]">默认工作目录</div>
                      <div className="text-[11.5px] text-[var(--muted)]">
                        新建畅聊室或会话未指定文件夹时，默认落在该目录下
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={savingWorkspace}
                      onClick={async () => {
                        setSavingWorkspace(true);
                        try {
                          await onChangeDefaultWorkspaceDir("");
                        } finally {
                          setSavingWorkspace(false);
                        }
                      }}
                      className="shrink-0 text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--ink)] disabled:opacity-40"
                    >
                      恢复默认
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={workspaceInput}
                      onChange={(e) => setWorkspaceInput(e.target.value)}
                      placeholder="~/.agent-bridge/workspaces"
                      className="h-9 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 font-mono text-[12px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
                    />
                    <button
                      type="button"
                      disabled={savingWorkspace || workspaceInput.trim() === defaultWorkspaceDir}
                      onClick={async () => {
                        setSavingWorkspace(true);
                        try {
                          await onChangeDefaultWorkspaceDir(workspaceInput.trim());
                        } finally {
                          setSavingWorkspace(false);
                        }
                      }}
                      className="h-9 shrink-0 rounded-xl bg-[var(--charcoal)] px-3.5 text-[12px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-90 disabled:opacity-35"
                    >
                      {savingWorkspace ? "保存中" : "保存"}
                    </button>
                  </div>
                </div>
              </>
            )}

            {tab === "collab" && (
              <>
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13.5px] font-medium text-[var(--ink)]">全局转发人工审批</div>
                    <div className="text-[11.5px] text-[var(--muted)]">
                      开启后，跨 Agent 转发与高风险工具调用需人工放行
                    </div>
                  </div>
                  <Switch
                    checked={globalRequireApproval}
                    onChange={(v) => onToggleGlobalApproval(v)}
                    accent
                    ariaLabel="切换全局转发人工审批"
                  />
                </div>

                <div className="h-px bg-[var(--border)]" />

                <div className="space-y-2">
                  <div className="text-[13.5px] font-medium text-[var(--ink)]">默认协作模式</div>
                  <div className="space-y-1.5">
                    {modes.map((m) => {
                      const active = m.id === activeModeId;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => onChangeMode(m.id)}
                          className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                            active
                              ? "border-[var(--ink)] bg-[var(--bg-soft)]"
                              : "border-[var(--border)] bg-[var(--bg-sidebar)] hover:border-[var(--border-strong)]"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-[13px] font-semibold text-[var(--ink)]">{m.name}</div>
                            {m.shortDesc && (
                              <div className="truncate text-[11.5px] text-[var(--muted)]">
                                {m.shortDesc}
                              </div>
                            )}
                          </div>
                          <span className="shrink-0 font-mono text-[10.5px] text-[var(--muted)]">
                            {m.id}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="h-px bg-[var(--border)]" />

                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13.5px] font-medium text-[var(--ink)]">项目文件夹显示管理</div>
                    <div className="text-[11.5px] text-[var(--muted)]">
                      {hiddenProjectCount > 0
                        ? `当前已隐藏 ${hiddenProjectCount} 个工作文件夹`
                        : "当前所有工作文件夹均已显示"}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenHiddenProjects();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)]"
                  >
                    <FolderKanban className="h-3.5 w-3.5" />
                    管理项目
                  </button>
                </div>
              </>
            )}

            {tab === "runtime" && (
              <>
                {/* Antigravity CLI & ACP Capability */}
                <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--bg-sidebar)] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-[var(--ink)]">
                      Antigravity CLI & ACP 能力
                    </span>
                    <span className="rounded-full bg-[var(--bg-surface)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--ink)]">
                      {agyRuntime?.version ? `v${agyRuntime.version}` : "未探测"}
                    </span>
                  </div>

                  {agyRuntime?.previousVersion &&
                    agyRuntime.version &&
                    agyRuntime.previousVersion !== agyRuntime.version && (
                      <div className="flex items-center gap-1.5 rounded-xl bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11.5px] font-medium text-[#161618]">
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
                          className="rounded-md bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--ink-2)]"
                        >
                          session.{cap}
                        </span>
                      ))}
                      {(agyRuntime.capabilities.antigravityMeta || []).map((cap) => (
                        <span
                          key={`m-${cap}`}
                          className="rounded-md bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--muted)]"
                        >
                          {cap}
                        </span>
                      ))}
                    </div>
                  )}

                  {agyRuntime?.addedCapabilities && agyRuntime.addedCapabilities.length > 0 && (
                    <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11.5px] text-[var(--ink)]">
                      ✨ 新开放 ACP 能力：{agyRuntime.addedCapabilities.join(", ")}
                    </div>
                  )}

                  {agyNote && (
                    <div className="text-[11.5px] leading-relaxed text-[var(--muted)]">{agyNote}</div>
                  )}

                  <div className="grid grid-cols-2 gap-2 pt-0.5">
                    <button
                      type="button"
                      disabled={agyBusy !== null}
                      onClick={async () => {
                        setAgyBusy("probe");
                        setAgyNote(null);
                        try {
                          const res = await refreshAgyRuntime();
                          onRefreshState();
                          setAgyNote(
                            res.runtime?.version
                              ? `已刷新：v${res.runtime.version}（${res.runtime.capabilities?.sessionCapabilities?.length || 0} 项会话能力）`
                              : "探测完成",
                          );
                          onToast("已刷新 agy 能力快照");
                        } catch (e) {
                          setAgyNote(e instanceof Error ? e.message : "探测失败");
                        } finally {
                          setAgyBusy(null);
                        }
                      }}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] py-2 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)] disabled:opacity-45"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${agyBusy === "probe" ? "animate-spin" : ""}`} />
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
                          onRefreshState();
                          if (res.upgraded) {
                            setAgyNote(`已升级：v${res.beforeVersion} → v${res.afterVersion}`);
                            onToast(`agy 已升级到 v${res.afterVersion}`);
                          } else {
                            setAgyNote(
                              res.output || `当前已是最新 v${res.afterVersion || agyRuntime?.version || ""}`,
                            );
                            onToast("agy 已是最新版本");
                          }
                        } catch (e) {
                          const msg = e instanceof Error ? e.message : "更新失败";
                          setAgyNote(msg);
                          onToast(msg);
                        } finally {
                          setAgyBusy(null);
                        }
                      }}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] py-2 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-soft)] disabled:opacity-45"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {agyBusy === "update" ? "更新中…" : "检查更新 agy"}
                    </button>
                  </div>
                </div>

                {/* Doctor Diagnostics */}
                <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--bg-sidebar)] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[13px] font-semibold text-[var(--ink)]">端到端环境自检</div>
                      <div className="text-[11.5px] text-[var(--muted)]">
                        校验 Node.js、agy acp 与 Codex 真实连通性
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={doctorLoading}
                      onClick={runDoctorCheck}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--charcoal)] px-3 py-1.5 text-[12px] font-medium text-[var(--charcoal-fg)] hover:opacity-90 disabled:opacity-45"
                    >
                      <Stethoscope className="h-3.5 w-3.5" />
                      {doctorLoading ? "检测中…" : "运行自检"}
                    </button>
                  </div>

                  {doctor && (
                    <div className="space-y-1.5 rounded-xl bg-[var(--bg-surface)] p-3 text-[11.5px]">
                      {doctor.checks.map((c, idx) => (
                        <div key={`${c.name}-${idx}`} className="flex items-center justify-between gap-2">
                          <span className="shrink-0 font-medium text-[var(--ink)]">
                            {c.ok ? "✓" : "✕"} {c.name}
                          </span>
                          <span className="truncate text-[var(--muted)]">{c.detail}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
