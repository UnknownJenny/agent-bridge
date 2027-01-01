"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  Eye,
  FileCode2,
  GitBranch,
  Minus,
  PanelRight,
  PictureInPicture2,
  Plus,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import type { GitFileDiffResponse, GitFileEntry, GitStatusResponse } from "@/lib/types";
import {
  discardGitFileApi,
  fetchGitDiff,
  fetchGitStatus,
  stageGitFileApi,
  unstageGitFileApi,
} from "@/lib/api";
import { ResizableSideDock } from "./ui/ResizableSideDock";
import { WorkspaceFilesView } from "./WorkspaceFilesView";

interface GitDiffPanelProps {
  open: boolean;
  cwd: string;
  desktopWidth: number;
  resizing: boolean;
  onStartResize: (clientX: number) => void;
  onResetWidth: () => void;
  onClose: () => void;
  onToast?: (msg: string) => void;
  onCountChange?: (count: number) => void;
}

export function GitDiffPanel({
  open,
  cwd,
  desktopWidth,
  resizing,
  onStartResize,
  onResetWidth,
  onClose,
  onToast,
  onCountChange,
}: GitDiffPanelProps) {
  const [panelTab, setPanelTab] = useState<"diff" | "files">("diff");
  const [filesRefreshTick, setFilesRefreshTick] = useState(0);
  const [status, setStatus] = useState<GitStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [viewStaged, setViewStaged] = useState(false);
  const [diffRes, setDiffRes] = useState<GitFileDiffResponse | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [confirmDiscardPath, setConfirmDiscardPath] = useState<string | null>(null);
  const [busyPath, setBusyPath] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    if (!cwd) {
      setStatus(null);
      onCountChange?.(0);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const data = await fetchGitStatus(cwd);
      setStatus(data);
      onCountChange?.(data.totals?.count || 0);
      if (data.files.length > 0) {
        setSelectedFile((prev) =>
          prev && data.files.some((f) => f.path === prev) ? prev : data.files[0].path,
        );
      } else {
        setSelectedFile(null);
        setDiffRes(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取 Git 状态失败");
    } finally {
      setLoading(false);
    }
  }, [cwd, onCountChange]);

  useEffect(() => {
    if (!cwd) return;
    void loadStatus();
  }, [cwd, open, loadStatus]);

  const loadDiff = useCallback(
    async (filePath: string, staged: boolean) => {
      if (!cwd || !filePath) return;
      setLoadingDiff(true);
      try {
        const res = await fetchGitDiff(cwd, filePath, staged);
        setDiffRes(res);
      } catch (err) {
        setDiffRes({
          ok: false,
          path: filePath,
          error: err instanceof Error ? err.message : "读取 Diff 失败",
        });
      } finally {
        setLoadingDiff(false);
      }
    },
    [cwd],
  );

  useEffect(() => {
    if (!open || !selectedFile) return;
    const entry = status?.files.find((f) => f.path === selectedFile);
    const effectiveStaged = entry ? (viewStaged && entry.staged ? true : !entry.unstaged && entry.staged) : false;
    void loadDiff(selectedFile, effectiveStaged);
  }, [open, selectedFile, viewStaged, status, loadDiff]);

  const handleStage = async (filePath: string) => {
    setBusyPath(filePath);
    try {
      const next = await stageGitFileApi(cwd, filePath);
      setStatus(next);
      onCountChange?.(next.totals?.count || 0);
      onToast?.(filePath === "*" ? "已暂存全部变更" : `已暂存 ${filePath}`);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "暂存失败");
    } finally {
      setBusyPath(null);
    }
  };

  const handleUnstage = async (filePath: string) => {
    setBusyPath(filePath);
    try {
      const next = await unstageGitFileApi(cwd, filePath);
      setStatus(next);
      onCountChange?.(next.totals?.count || 0);
      onToast?.(filePath === "*" ? "已取消全部暂存" : `已取消暂存 ${filePath}`);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "取消暂存失败");
    } finally {
      setBusyPath(null);
    }
  };

  const handleDiscard = async (filePath: string) => {
    setBusyPath(filePath);
    setConfirmDiscardPath(null);
    try {
      const next = await discardGitFileApi(cwd, filePath);
      setStatus(next);
      onCountChange?.(next.totals?.count || 0);
      if (selectedFile === filePath) {
        setSelectedFile(next.files[0]?.path || null);
      }
      onToast?.(`已还原 ${filePath}`);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "还原失败");
    } finally {
      setBusyPath(null);
    }
  };

  if (!open) return null;

  const activeEntry: GitFileEntry | undefined = status?.files.find((f) => f.path === selectedFile);
  const diffLines = (diffRes?.diff || "").split("\n");

  const statusBadge = (f: GitFileEntry) => {
    if (f.status === "untracked") return { text: "U", cls: "text-emerald-600 dark:text-emerald-400" };
    if (f.worktreeStatus === "D" || f.indexStatus === "D")
      return { text: "D", cls: "text-rose-600 dark:text-rose-400" };
    if (f.staged && !f.unstaged) return { text: "S", cls: "text-sky-600 dark:text-sky-400" };
    return { text: "M", cls: "text-amber-600 dark:text-amber-400" };
  };

  return (
    <ResizableSideDock
      open={open}
      storageKey="agent-bridge:diffFloatRect"
      desktopWidth={desktopWidth}
      resizing={resizing}
      onStartResize={onStartResize}
      onResetWidth={onResetWidth}
      onClose={onClose}
      ariaLabel="文件与变更面板"
    >
      {({ floating, toggleFloating, onHeaderPointerDown }) => (
        <aside className="flex h-full w-full flex-col bg-[var(--bg-sidebar)] text-[var(--ink)]">
          {/* Header: IDE-style [变更 Diff | 项目文件] dual tab (draggable to detach/float!) */}
          <div
            onPointerDown={onHeaderPointerDown}
            onDoubleClick={(e) => {
              if (!(e.target as HTMLElement).closest("button")) toggleFloating();
            }}
            title={floating ? "按住标题栏拖动，双击贴回右侧" : "按住标题栏向外拖可浮动，双击切换浮动"}
            className="flex h-[52px] shrink-0 touch-none select-none items-center justify-between gap-2 border-b border-[var(--border)] px-3 cursor-grab active:cursor-grabbing"
          >
            <div className="flex min-w-0 items-center gap-2">
              <div className="inline-flex shrink-0 rounded-full bg-[var(--bg-soft)] p-0.5 text-[11.5px]">
                <button
                  type="button"
                  onClick={() => setPanelTab("diff")}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition ${
                    panelTab === "diff"
                      ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                      : "text-[var(--muted)] hover:text-[var(--ink)]"
                  }`}
                >
                  <span>变更</span>
                  {status?.isRepo && status.totals.count > 0 && (
                    <span className="font-mono text-[10.5px] tabular-nums opacity-75">
                      {status.totals.count}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setPanelTab("files")}
                  className={`rounded-full px-2.5 py-1 transition ${
                    panelTab === "files"
                      ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                      : "text-[var(--muted)] hover:text-[var(--ink)]"
                  }`}
                >
                  文件
                </button>
              </div>
              {panelTab === "diff" && status?.branch && (
                <span className="inline-flex min-w-0 items-center gap-1 truncate rounded-full bg-[var(--bg-soft)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--ink-2)]">
                  <GitBranch className="h-3 w-3 shrink-0 opacity-70" />
                  <span className="truncate">{status.branch}</span>
                </span>
              )}
              {panelTab === "diff" && status?.isRepo && (status.totals.added > 0 || status.totals.deleted > 0) && (
                <span className="shrink-0 font-mono text-[11px] tabular-nums">
                  <span className="text-emerald-600 dark:text-emerald-400">+{status.totals.added}</span>{" "}
                  <span className="text-rose-600 dark:text-rose-400">-{status.totals.deleted}</span>
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  if (panelTab === "diff") void loadStatus();
                  else setFilesRefreshTick((n) => n + 1);
                }}
                disabled={panelTab === "diff" && loading}
                title={panelTab === "diff" ? "刷新 Git 状态" : "刷新文件树"}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)] disabled:opacity-40"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${panelTab === "diff" && loading ? "animate-spin" : ""}`} />
              </button>
              <button
                type="button"
                onClick={toggleFloating}
                title={floating ? "贴回右侧分栏" : "移出为自由浮动窗口"}
                className="hidden h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)] lg:flex"
              >
                {floating ? (
                  <PanelRight className="h-3.5 w-3.5" />
                ) : (
                  <PictureInPicture2 className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={onClose}
                title="关闭右侧面板"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

      {/* Body */}
      {panelTab === "files" ? (
        <WorkspaceFilesView cwd={cwd} refreshSignal={filesRefreshTick} onToast={onToast} />
      ) : !cwd || (status && !status.isRepo) ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-[12.5px] text-[var(--muted)]">
          <FileCode2 className="h-7 w-7 opacity-40" />
          <p>当前会话目录不是 Git 仓库</p>
          {cwd && <p className="break-all font-mono text-[11px] opacity-70">{cwd}</p>}
        </div>
      ) : error ? (
        <div className="p-4 text-[12.5px] text-[var(--danger)]">{error}</div>
      ) : !status || status.files.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-[12.5px] text-[var(--muted)]">
          <Check className="h-7 w-7 text-emerald-500 opacity-70" />
          <p>工作区干净，暂无未提交改动</p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Compact file list */}
          <div className="max-h-[38%] shrink-0 overflow-y-auto border-b border-[var(--border)] bg-[var(--bg-surface)]">
            <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-1.5 text-[11px] text-[var(--muted)]">
              <span>{status.files.length} 个改动文件</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busyPath !== null}
                  onClick={() => void handleStage("*")}
                  className="rounded px-1.5 py-0.5 hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
                >
                  全部暂存
                </button>
                <button
                  type="button"
                  disabled={busyPath !== null}
                  onClick={() => void handleUnstage("*")}
                  className="rounded px-1.5 py-0.5 hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
                >
                  取消暂存
                </button>
              </div>
            </div>
            <div className="divide-y divide-[var(--border)]/50">
              {status.files.map((f) => {
                const active = f.path === selectedFile;
                const badge = statusBadge(f);
                return (
                  <div
                    key={f.path}
                    onClick={() => {
                      setSelectedFile(f.path);
                      setConfirmDiscardPath(null);
                    }}
                    className={`group flex cursor-pointer items-center gap-2 px-3 py-1.5 text-[12px] transition ${
                      active
                        ? "bg-[var(--bg-soft)] font-medium text-[var(--ink)]"
                        : "text-[var(--ink-2)] hover:bg-[var(--bg-sidebar)]"
                    }`}
                  >
                    <span className={`w-3.5 shrink-0 font-mono text-[11px] font-bold ${badge.cls}`}>
                      {badge.text}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]" title={f.path}>
                      {f.path}
                    </span>
                    <span className="shrink-0 font-mono text-[10.5px] tabular-nums opacity-80">
                      {f.added > 0 && <span className="text-emerald-600 dark:text-emerald-400">+{f.added}</span>}
                      {f.added > 0 && f.deleted > 0 ? " " : ""}
                      {f.deleted > 0 && <span className="text-rose-600 dark:text-rose-400">-{f.deleted}</span>}
                    </span>
                    <div
                      className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {f.unstaged && (
                        <button
                          type="button"
                          disabled={busyPath === f.path}
                          onClick={() => void handleStage(f.path)}
                          title="暂存此文件"
                          className="rounded p-1 hover:bg-[var(--bg-surface)]"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      )}
                      {f.staged && (
                        <button
                          type="button"
                          disabled={busyPath === f.path}
                          onClick={() => void handleUnstage(f.path)}
                          title="取消暂存"
                          className="rounded p-1 hover:bg-[var(--bg-surface)]"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                      )}
                      {f.unstaged && (
                        <button
                          type="button"
                          disabled={busyPath === f.path}
                          onClick={() => setConfirmDiscardPath(f.path)}
                          title="还原改动"
                          className="rounded p-1 text-[var(--danger)] hover:bg-[var(--bg-surface)]"
                        >
                          <RotateCcw className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Discard confirmation bar */}
          {confirmDiscardPath && (
            <div className="flex items-center justify-between gap-2 border-b border-[var(--danger)]/40 bg-rose-500/10 px-3 py-2 text-[11.5px]">
              <span className="truncate text-[var(--ink)]">
                确认还原 <code className="font-mono">{confirmDiscardPath}</code>？不可撤销
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleDiscard(confirmDiscardPath)}
                  className="rounded-md bg-[var(--danger)] px-2 py-0.5 text-white"
                >
                  确认还原
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDiscardPath(null)}
                  className="rounded-md border border-[var(--border)] px-2 py-0.5 text-[var(--ink-2)]"
                >
                  取消
                </button>
              </div>
            </div>
          )}

          {/* Diff toolbar */}
          {activeEntry && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-1.5 text-[11.5px]">
              <span className="min-w-0 flex-1 truncate font-mono text-[var(--ink)]">
                {activeEntry.path}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {status?.repoRoot && (
                  <button
                    type="button"
                    onClick={() => {
                      const fullPath = `${status.repoRoot}/${activeEntry.path}`;
                      window.dispatchEvent(
                        new CustomEvent("agent-bridge:preview-file", { detail: { path: fullPath } }),
                      );
                    }}
                    title="预览完整文件内容"
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--ink-2)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
                  >
                    <Eye className="h-3 w-3" />
                    <span>全文</span>
                  </button>
                )}
                {activeEntry.staged && activeEntry.unstaged && (
                  <div className="flex shrink-0 rounded-lg border border-[var(--border)] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setViewStaged(false)}
                      className={`rounded-md px-2 py-0.5 ${
                        !viewStaged ? "bg-[var(--charcoal)] text-[var(--charcoal-fg)]" : "text-[var(--muted)]"
                      }`}
                    >
                      未暂存
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewStaged(true)}
                      className={`rounded-md px-2 py-0.5 ${
                        viewStaged ? "bg-[var(--charcoal)] text-[var(--charcoal-fg)]" : "text-[var(--muted)]"
                      }`}
                    >
                      已暂存
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Unified diff viewer */}
          <div className="min-h-0 flex-1 overflow-auto bg-[var(--bg-surface)] font-mono text-[11.5px] leading-[1.55] [font-variant-ligatures:none]">
            {loadingDiff ? (
              <div className="p-4 text-[var(--muted)]">加载 Diff…</div>
            ) : diffRes?.error ? (
              <div className="p-4 text-[var(--danger)]">{diffRes.error}</div>
            ) : diffRes?.binary ? (
              <div className="p-4 text-[var(--muted)]">二进制文件，暂不展示文本 Diff</div>
            ) : !diffRes?.diff ? (
              <div className="p-4 text-[var(--muted)]">无文本差异</div>
            ) : (
              <div className="py-1.5">
                {diffRes.tooLarge && diffRes.reason && (
                  <div className="mx-3 mb-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-700 dark:text-amber-300">
                    {diffRes.reason}
                  </div>
                )}
                {diffLines.map((line, idx) => {
                  let cls = "px-3 whitespace-pre";
                  if (line.startsWith("+") && !line.startsWith("+++")) {
                    cls += " bg-emerald-500/12 text-emerald-800 dark:text-emerald-200";
                  } else if (line.startsWith("-") && !line.startsWith("---")) {
                    cls += " bg-rose-500/12 text-rose-800 dark:text-rose-200";
                  } else if (line.startsWith("@@")) {
                    cls += " bg-sky-500/10 text-sky-700 dark:text-sky-300";
                  } else if (line.startsWith("diff --git") || line.startsWith("index ") || line.startsWith("---") || line.startsWith("+++")) {
                    cls += " text-[var(--muted)]";
                  } else {
                    cls += " text-[var(--ink-2)]";
                  }
                  return (
                    <div key={idx} className={cls}>
                      {line || " "}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
      )}
    </ResizableSideDock>
  );
}
