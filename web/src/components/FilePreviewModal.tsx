"use client";

import React, { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Code2, Copy, ExternalLink, FileText, FolderOpen, X } from "lucide-react";
import { postJson } from "@/lib/api";

interface FilePreviewData {
  ok?: boolean;
  path: string;
  name: string;
  ext?: string;
  isMarkdown?: boolean;
  isImage?: boolean;
  isDirectory?: boolean;
  isBinary?: boolean;
  size?: number;
  truncated?: boolean;
  content?: string;
  error?: string;
}

interface FilePreviewModalProps {
  filePath: string | null;
  onClose: () => void;
  onToast?: (msg: string) => void;
}

export function FilePreviewModal({ filePath, onClose, onToast }: FilePreviewModalProps) {
  const [data, setData] = useState<FilePreviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [rawMode, setRawMode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [modalSize, setModalSize] = useState<{ w: number; h: number } | null>(null);

  const handleCornerResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const box = (e.currentTarget.parentElement as HTMLElement | null)?.getBoundingClientRect();
    const startW = modalSize?.w || Math.round(box?.width || 760);
    const startH = modalSize?.h || Math.round(box?.height || 620);
    const startX = e.clientX;
    const startY = e.clientY;
    document.body.style.userSelect = "none";

    const onMove = (ev: PointerEvent) => {
      const maxW = Math.max(420, window.innerWidth - 32);
      const maxH = Math.max(320, window.innerHeight - 32);
      // Centered dialog expands symmetrically from center, so double delta feels 1:1 under cursor
      const nextW = Math.round(Math.max(420, Math.min(maxW, startW + (ev.clientX - startX) * 2)));
      const nextH = Math.round(Math.max(320, Math.min(maxH, startH + (ev.clientY - startY) * 2)));
      setModalSize({ w: nextW, h: nextH });
    };
    const onUp = () => {
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  useEffect(() => {
    if (!filePath) return;
    let alive = true;
    setLoading(true);
    setErr(null);
    setData(null);
    setRawMode(false);
    fetch(`/api/local-file?path=${encodeURIComponent(filePath)}`, { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => ({}))) as FilePreviewData;
        if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
        return json;
      })
      .then((json) => {
        if (!alive) return;
        if (json.isDirectory || json.isBinary) {
          postJson("/api/open-path", { path: json.path }).catch(() => {});
          onToast?.(`已用系统应用打开：${json.name}`);
          onClose();
          return;
        }
        setData(json);
      })
      .catch((e) => {
        if (alive) setErr(e instanceof Error ? e.message : "读取文件失败");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [filePath, onClose, onToast]);

  useEffect(() => {
    if (!filePath) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [filePath, onClose]);

  if (!filePath) return null;

  const copyContent = async () => {
    if (!data?.content) return;
    try {
      await navigator.clipboard.writeText(data.content);
      setCopied(true);
      onToast?.("已复制文件内容");
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs md:p-8"
      onClick={onClose}
    >
      <div
        style={
          modalSize
            ? { width: `${modalSize.w}px`, height: `${modalSize.h}px` }
            : { width: "min(90vw, 760px)", height: "min(82vh, 680px)" }
        }
        className="relative flex flex-col overflow-hidden rounded-3xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 shrink-0 text-[var(--muted)]" />
              <h3 className="truncate text-[14px] font-bold text-[var(--ink)]">
                {data?.name || filePath.split("/").pop() || "文件预览"}
              </h3>
              {data?.truncated && (
                <span className="shrink-0 rounded-full bg-[var(--bg-soft)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                  仅显示前 512KB
                </span>
              )}
            </div>
            <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--muted)]">
              {data?.path || filePath}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {data?.isMarkdown && (
              <button
                type="button"
                onClick={() => setRawMode((v) => !v)}
                className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 text-[11.5px] font-medium text-[var(--ink-2)] hover:text-[var(--ink)]"
              >
                <Code2 className="h-3.5 w-3.5" />
                {rawMode ? "渲染视图" : "源码"}
              </button>
            )}
            {data?.content && (
              <button
                type="button"
                onClick={copyContent}
                title="复制全文"
                className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 text-[11.5px] font-medium text-[var(--ink-2)] hover:text-[var(--ink)]"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                复制
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                postJson("/api/open-path", { path: data?.path || filePath })
                  .then(() => onToast?.("已用系统默认应用打开"))
                  .catch(() => onToast?.("打开失败"))
              }
              title="用系统默认应用打开"
              className="flex h-7 w-7 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg-sidebar)] text-[var(--ink-2)] hover:text-[var(--ink)]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                postJson("/api/open-path", { path: data?.path || filePath, reveal: true })
                  .then(() => onToast?.("已在 Finder 显示"))
                  .catch(() => onToast?.("定位失败"))
              }
              title="在 Finder 中显示"
              className="flex h-7 w-7 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg-sidebar)] text-[var(--ink-2)] hover:text-[var(--ink)]"
            >
              <FolderOpen className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)] hover:text-[var(--ink)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {loading ? (
            <div className="py-12 text-center text-[13px] text-[var(--muted)]">正在加载文件预览…</div>
          ) : err ? (
            <div className="space-y-2 py-10 text-center">
              <div className="text-[13.5px] font-medium text-[var(--danger)]">{err}</div>
              <button
                type="button"
                onClick={() => postJson("/api/open-path", { path: filePath }).catch(() => {})}
                className="rounded-full border border-[var(--border-strong)] px-3.5 py-1.5 text-[12px] text-[var(--ink)]"
              >
                尝试直接用系统打开
              </button>
            </div>
          ) : data?.isImage ? (
            <div className="flex min-h-full items-center justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/api/local-image?path=${encodeURIComponent(data.path)}`}
                alt={data.name || "image preview"}
                className="max-h-full max-w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] object-contain"
              />
            </div>
          ) : data?.isMarkdown && !rawMode ? (
            <div className="md-prose">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{data.content || ""}</ReactMarkdown>
            </div>
          ) : (
            <pre className="whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-[var(--ink)]">
              {data?.content || ""}
            </pre>
          )}
        </div>
        {/* Bottom-right corner resize grip (double-click resets default size) */}
        <div
          role="separator"
          aria-label="拖动调整文件预览窗口大小"
          title="拖动调整大小（双击还原默认）"
          onPointerDown={handleCornerResize}
          onDoubleClick={() => setModalSize(null)}
          className="group/corner absolute right-0 bottom-0 z-30 flex h-5 w-5 cursor-nwse-resize items-end justify-end p-1"
        >
          <span className="block h-2 w-2 rounded-br-[3px] border-r-2 border-b-2 border-[var(--muted)]/45 transition group-hover/corner:border-[var(--ink)]" />
        </div>
      </div>
    </div>
  );
}
