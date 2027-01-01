"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Eye,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  Maximize2,
  Search,
} from "lucide-react";
import type { WorkspaceFileResponse, WorkspaceTreeEntry } from "@/lib/types";
import { fetchWorkspaceFile, fetchWorkspaceTree } from "@/lib/api";
import { MarkdownView } from "./MarkdownView";

interface WorkspaceFilesViewProps {
  cwd: string;
  refreshSignal: number;
  onToast?: (msg: string) => void;
}

function fmtSize(bytes?: number): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function WorkspaceFilesView({
  cwd,
  refreshSignal,
  onToast,
}: WorkspaceFilesViewProps) {
  const [treeMap, setTreeMap] = useState<Record<string, WorkspaceTreeEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set([""]));
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set());
  const [showHidden, setShowHidden] = useState(false);
  const [filter, setFilter] = useState("");
  const [treeErr, setTreeErr] = useState("");

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [fileData, setFileData] = useState<WorkspaceFileResponse | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [mdRendered, setMdRendered] = useState(true);
  const [copied, setCopied] = useState(false);

  const loadDir = useCallback(
    async (dir: string, hiddenFlag = showHidden) => {
      if (!cwd) return;
      setLoadingDirs((prev) => new Set(prev).add(dir));
      setTreeErr("");
      try {
        const res = await fetchWorkspaceTree(cwd, dir, hiddenFlag);
        setTreeMap((prev) => ({ ...prev, [dir]: res.entries || [] }));
      } catch (err) {
        if (dir === "") {
          const msg = err instanceof Error ? err.message : "读取目录失败";
          setTreeErr(
            msg === "Not found" || msg === "HTTP 404"
              ? "后端服务尚未加载文件树接口，请运行 npm run server:restart 后点右上角刷新。"
              : msg,
          );
        }
      } finally {
        setLoadingDirs((prev) => {
          const next = new Set(prev);
          next.delete(dir);
          return next;
        });
      }
    },
    [cwd, showHidden],
  );

  // Reset & load root when cwd / showHidden / manual refresh changes
  useEffect(() => {
    setTreeMap({});
    setExpandedDirs(new Set([""]));
    setSelectedPath(null);
    setFileData(null);
    if (cwd) void loadDir("", showHidden);
  }, [cwd, showHidden, refreshSignal, loadDir]);

  const toggleDir = (dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) {
        next.delete(dirPath);
      } else {
        next.add(dirPath);
        if (!treeMap[dirPath]) {
          void loadDir(dirPath);
        }
      }
      return next;
    });
  };

  const openFile = useCallback(
    async (relPath: string) => {
      setSelectedPath(relPath);
      setLoadingFile(true);
      setMdRendered(true);
      try {
        const data = await fetchWorkspaceFile(cwd, relPath);
        setFileData(data);
      } catch (err) {
        setFileData({
          ok: false,
          path: relPath,
          error: err instanceof Error ? err.message : "读取文件失败",
        });
      } finally {
        setLoadingFile(false);
      }
    },
    [cwd],
  );

  const handleCopy = async () => {
    if (!fileData?.content) return;
    try {
      await navigator.clipboard.writeText(fileData.content);
      setCopied(true);
      onToast?.("已复制文件内容");
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  const q = filter.trim().toLowerCase();

  const renderNodes = (dirPath: string, depth: number): React.ReactNode => {
    const list = treeMap[dirPath] || [];
    const filtered = q
      ? list.filter((e) => e.isDir || e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q))
      : list;

    return filtered.map((entry) => {
      const isExpanded = expandedDirs.has(entry.path);
      const isBusy = loadingDirs.has(entry.path);

      if (entry.isDir) {
        return (
          <div key={entry.path}>
            <button
              type="button"
              onClick={() => toggleDir(entry.path)}
              style={{ paddingLeft: `${12 + depth * 14}px` }}
              className="flex w-full items-center gap-1.5 py-1.5 pr-3 text-left text-[12.5px] text-[var(--ink-2)] transition hover:bg-[var(--bg-sidebar)] hover:text-[var(--ink)]"
            >
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
              )}
              {isExpanded ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
              )}
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              {isBusy && <span className="text-[10.5px] text-[var(--muted)]">…</span>}
            </button>
            {isExpanded && renderNodes(entry.path, depth + 1)}
          </div>
        );
      }

      const isMd = /\.(md|mdx)$/i.test(entry.name);
      return (
        <button
          key={entry.path}
          type="button"
          onClick={() => void openFile(entry.path)}
          style={{ paddingLeft: `${28 + depth * 14}px` }}
          className="flex w-full items-center gap-1.5 py-1.5 pr-3 text-left text-[12px] text-[var(--ink-2)] transition hover:bg-[var(--bg-sidebar)] hover:text-[var(--ink)]"
        >
          {isMd ? (
            <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
          ) : (
            <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
          )}
          <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{entry.name}</span>
          {entry.size > 0 && (
            <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--muted)]">
              {fmtSize(entry.size)}
            </span>
          )}
        </button>
      );
    });
  };

  // Full-height file preview mode when a file is opened (spacious & IDE-clean for narrow drawer)
  if (selectedPath) {
    const lines = fileData?.content ? fileData.content.split("\n") : [];
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg-surface)]">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 py-2 text-[12px]">
          <button
            type="button"
            onClick={() => {
              setSelectedPath(null);
              setFileData(null);
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-[var(--ink-2)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>目录</span>
          </button>
          <span
            className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-[var(--ink)]"
            title={selectedPath}
          >
            {selectedPath}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {fileData?.isMarkdown && (
              <button
                type="button"
                onClick={() => setMdRendered((v) => !v)}
                title={mdRendered ? "查看源码" : "渲染 Markdown"}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--ink-2)] hover:text-[var(--ink)]"
              >
                {mdRendered ? <Code2 className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                <span>{mdRendered ? "源码" : "渲染"}</span>
              </button>
            )}
            {fileData?.content && (
              <button
                type="button"
                onClick={() => void handleCopy()}
                title="复制文件内容"
                className="flex h-6 w-6 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:text-[var(--ink)]"
              >
                {copied ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
              </button>
            )}
            {fileData?.absPath && (
              <button
                type="button"
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent("agent-bridge:preview-file", { detail: { path: fileData.absPath } }),
                  );
                }}
                title="在大窗口打开预览"
                className="flex h-6 w-6 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:text-[var(--ink)]"
              >
                <Maximize2 className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto">
          {loadingFile ? (
            <div className="p-4 text-[12px] text-[var(--muted)]">正在读取文件…</div>
          ) : fileData?.error ? (
            <div className="p-4 text-[12px] text-[var(--danger)]">{fileData.error}</div>
          ) : fileData?.isImage && fileData.absPath ? (
            <div className="flex items-center justify-center p-5">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/api/local-image?path=${encodeURIComponent(fileData.absPath)}`}
                alt={fileData.name || "preview"}
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent("agent-bridge:preview-file", { detail: { path: fileData.absPath } }),
                  );
                }}
                title="点击放大预览"
                className="max-h-[520px] max-w-full cursor-zoom-in rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] object-contain"
              />
            </div>
          ) : fileData?.isBinary ? (
            <div className="p-4 text-[12px] text-[var(--muted)]">
              二进制文件（{fmtSize(fileData.size)}），不支持文本预览
            </div>
          ) : fileData?.isMarkdown && mdRendered ? (
            <div className="p-4">
              <MarkdownView text={fileData.content || ""} />
            </div>
          ) : (
            <div className="py-2 font-mono text-[11.5px] leading-[1.6] [font-variant-ligatures:none]">
              {fileData?.truncated && (
                <div className="mx-3 mb-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-700 dark:text-amber-300">
                  文件超过 512 KB，仅预览前 512 KB
                </div>
              )}
              {lines.map((line, i) => (
                <div key={i} className="flex px-2 hover:bg-[var(--bg-sidebar)]/70">
                  <span className="w-9 shrink-0 pr-2.5 text-right text-[10.5px] tabular-nums text-[var(--muted)]/60 select-none">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1 whitespace-pre text-[var(--ink-2)]">
                    {line || " "}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // Full-height lazy file tree mode (zero awkward empty bottom void!)
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg-surface)]">
      {/* Compact filter + subtle hidden files toggle */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border)] px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 py-1.5">
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="过滤已展开目录中的文件…"
            className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--ink)] outline-none placeholder:text-[var(--muted)]"
          />
        </div>
        <button
          type="button"
          onClick={() => setShowHidden((v) => !v)}
          title={showHidden ? "隐藏点文件与构建目录" : "显示隐藏文件 (.env / .git 等)"}
          className={`shrink-0 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
            showHidden
              ? "border-[var(--border-strong)] bg-[var(--bg-soft)] text-[var(--ink)]"
              : "border-[var(--border)] bg-transparent text-[var(--muted)] hover:bg-[var(--bg-sidebar)] hover:text-[var(--ink)]"
          }`}
        >
          隐藏项
        </button>
      </div>

      {/* Full-height File Tree */}
      <div className="min-h-0 flex-1 overflow-y-auto py-1.5">
        {treeErr ? (
          <div className="m-3 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] p-3.5 text-[12px] leading-relaxed text-[var(--ink-2)]">
            {treeErr}
          </div>
        ) : (treeMap[""] || []).length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-1.5 p-6 text-center text-[12px] text-[var(--muted)]">
            <Folder className="h-6 w-6 opacity-35" />
            <span>{loadingDirs.has("") ? "正在加载项目目录…" : "当前目录为空"}</span>
          </div>
        ) : (
          renderNodes("", 0)
        )}
      </div>
    </div>
  );
}
