"use client";

import React, { useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { Check, Copy } from "lucide-react";
import { postJson, resolveImgSrc } from "@/lib/api";

async function copyTextReliable(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function extractNodeText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return "";
}

function CodeBlock({ children }: { children?: React.ReactNode }) {
  const [copied, setCopied] = useState(false);

  let language = "";
  if (React.isValidElement<{ className?: string }>(children)) {
    const cls = String(children.props.className || "");
    const m = cls.match(/language-([a-zA-Z0-9_+-]+)/);
    if (m?.[1]) language = m[1].toLowerCase();
  }
  const rawCode = extractNodeText(children).replace(/\n$/, "");

  const handleCopy = async () => {
    const ok = await copyTextReliable(rawCode);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--code-bg)]">
      <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-1.5 text-[11px] text-[var(--muted)] select-none">
        <span className="font-mono">{language || "code"}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          title="复制代码块"
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink-2)] transition hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <pre className="!m-0 !rounded-none !border-0 !bg-transparent !px-3.5 !py-3 overflow-x-auto [font-variant-ligatures:none]">
        {children}
      </pre>
    </div>
  );
}

/**
 * Normalize LaTeX \[...\] and \(...\) delimiters to $$...$$ and $...$ outside
 * fenced/inline code blocks so both ChatGPT/Codex and Gemini math formats render.
 */
function normalizeLatexDelimiters(input: string): string {
  if (!input || (!input.includes("\\[") && !input.includes("\\("))) return input;
  const parts = input.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part; // preserve code blocks & inline code untouched
      return part
        .replace(/\\\[([\s\S]+?)\\\]/g, (_, body) => `\n$$\n${String(body).trim()}\n$$\n`)
        .replace(/\\\((.+?)\\\)/g, (_, body) => `$${String(body).trim()}$`);
    })
    .join("");
}

interface MarkdownViewProps {
  text: string;
  raw?: boolean;
  onZoomImage?: (src: string) => void;
}

export const MarkdownView = React.memo(function MarkdownView({
  text,
  raw = false,
  onZoomImage,
}: MarkdownViewProps) {
  const normalized = useMemo(() => normalizeLatexDelimiters(text || ""), [text]);

  if (raw) {
    return (
      <pre className="whitespace-pre-wrap break-words font-mono text-[calc(var(--chat-font,14.5px)*0.88)] leading-relaxed text-[var(--ink-2)]">
        {text}
      </pre>
    );
  }

  return (
    <div className="md-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { strict: false, throwOnError: false }]]}
        components={{
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          a: ({ href, children, ...props }) => {
            const url = href || "";
            if (url.startsWith("file://") || url.startsWith("/Users/") || url.startsWith("/")) {
              return (
                <a
                  {...props}
                  href={url}
                  onClick={(e) => {
                    e.preventDefault();
                    if (typeof window !== "undefined") {
                      window.dispatchEvent(
                        new CustomEvent("agent-bridge:preview-file", { detail: { path: url } }),
                      );
                    } else {
                      postJson("/api/open-path", { path: url }).catch(() => {});
                    }
                  }}
                >
                  {children}
                </a>
              );
            }
            return (
              <a {...props} href={url} target="_blank" rel="noreferrer">
                {children}
              </a>
            );
          },
          img: ({ src, alt }) => {
            const resolved = resolveImgSrc(typeof src === "string" ? src : "");
            if (!resolved) return null;
            return (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={resolved}
                alt={alt || "image"}
                loading="lazy"
                onClick={() => onZoomImage?.(resolved)}
              />
            );
          },
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
});
